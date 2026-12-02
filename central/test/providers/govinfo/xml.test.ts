import { describe, it, expect } from 'vitest'
import { parseXml, XmlError, type XmlNode } from '../../../src/providers/govinfo/xml'
import { fixtureFiles } from '../../helpers/govinfoZip'

// The parser reads GovInfo's machine-written Bill Status files and nothing
// else, so it is strict: anything that isn't well-formed XML throws, and the
// provider fails closed on it.

const root = (xml: string) => parseXml(xml).root
const names = (n: XmlNode) => n.children.map(c => c.name)

describe('reading well-formed XML', () => {
  it('reads elements, their text, and their children in order', () => {
    const r = root('<a><b>one</b><c><d>two</d><d>three</d></c></a>')
    expect(r.name).toBe('a')
    expect(names(r)).toEqual(['b', 'c'])
    expect(r.children[0].text).toBe('one')
    expect(r.children[1].children.map(c => c.text)).toEqual(['two', 'three'])
  })

  it('skips the declaration, comments, processing instructions, and the whitespace between elements', () => {
    const r = root('<?xml version="1.0" encoding="utf-8" standalone="no"?>\n<!-- generated -->\n<a>\n  <b>x</b>\n  <!-- inner -->\n</a>\n')
    expect(r.name).toBe('a')
    expect(r.text.trim()).toBe('')
    expect(names(r)).toEqual(['b'])
  })

  it('reads empty and self-closing elements as empty text', () => {
    const r = root('<a><b/><c></c><d />' + '</a>')
    expect(r.children.map(c => [c.name, c.text, c.children.length])).toEqual([['b', '', 0], ['c', '', 0], ['d', '', 0]])
  })

  it('decodes the five predefined entities and numeric references', () => {
    expect(root('<a>&lt;p&gt;Tom &amp; Jerry&apos;s &quot;show&quot; &#8212; &#x2019;</a>').text).toBe('<p>Tom & Jerry\'s "show" — ’')
  })

  it('does not decode twice: &amp;lt; is the text &lt;', () => {
    expect(root('<a>&amp;lt;</a>').text).toBe('&lt;')
  })

  it('reads a CDATA section as its text, entities and all', () => {
    expect(root('<a><![CDATA[<p>5 < 6 &amp; more</p>]]></a>').text).toBe('<p>5 < 6 &amp; more</p>')
  })

  it('reads names with a namespace prefix, and attributes it ignores', () => {
    const r = root('<billStatus><dublinCore xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:format a=\'1\' b="2 > 1">text/xml</dc:format></dublinCore></billStatus>')
    expect(r.children[0].children[0]).toMatchObject({ name: 'dc:format', text: 'text/xml' })
  })

  it('keeps non-ASCII text, and reads a file as large as the largest bill', () => {
    expect(root('<a>Veterans’ Affairs — Español</a>').text).toBe('Veterans’ Affairs — Español')
    const big = `<a>${'<b><c>x</c></b>'.repeat(200_000)}</a>`
    expect(root(big).children).toHaveLength(200_000)
  })

  it('reads every recorded Bill Status file', () => {
    for (const [name, xml] of fixtureFiles) {
      const r = root(xml)
      expect(r.name, name).toBe('billStatus')
      expect(names(r), name).toEqual(expect.arrayContaining(['version', 'bill', 'dublinCore']))
    }
  })
})

describe('attributes', () => {
  // The House Clerk's roll call files name each voter in attributes (`name-id`, `party`, `state`), and senate.gov's member list gives each senator's LIS id in one.
  it('reads an element\'s attributes by name, in either kind of quote', () => {
    const r = root(`<a x="1" y='two'><b name-id="A000370" party="D">Adams</b></a>`)
    expect(r.attrs).toEqual({ x: '1', y: 'two' })
    expect(r.children[0].attrs).toEqual({ 'name-id': 'A000370', party: 'D' })
    expect(r.children[0].text).toBe('Adams')
  })

  it('reads the attributes of a self-closing element, and of an element with spaces around its equals signs', () => {
    const r = root('<a><b id = "7" /><c   k="v"  /></a>')
    expect(r.children.map(c => c.attrs)).toEqual([{ id: '7' }, { k: 'v' }])
  })

  it('decodes entities in an attribute value, once', () => {
    expect(root('<a v="Tom &amp; Jerry&apos;s &#8212; &amp;lt;"/>').attrs).toEqual({ v: 'Tom & Jerry\'s — &lt;' })
  })

  it('gives an element with no attributes an empty set, and one with an empty value an empty string', () => {
    const r = root('<a><b/><c k=""/></a>')
    expect(r.attrs).toEqual({})
    expect(r.children[0].attrs).toEqual({})
    expect(r.children[1].attrs).toEqual({ k: '' })
  })

  it('keeps an attribute value that holds the other kind of quote', () => {
    expect(root(`<a v="it's" w='say "hi"'/>`).attrs).toEqual({ v: 'it\'s', w: 'say "hi"' })
  })

  it.each([
    ['an attribute named twice', '<a x="1" x="2"/>'],
    ['an attribute value with an & that isn\'t an entity', '<a x="fish & chips"/>'],
    ['an attribute value with an unknown entity', '<a x="&nbsp;"/>'],
  ])('throws on %s', (_what, text) => {
    expect(() => parseXml(text)).toThrow(XmlError)
  })

  it('reads every attribute of a recorded House Clerk file\'s voters', () => {
    const rollcall = '<rollcall-vote><vote-data><recorded-vote><legislator name-id="A000370" sort-field="Adams" unaccented-name="Adams" party="D" state="NC" role="legislator">Adams</legislator><vote>Yea</vote></recorded-vote></vote-data></rollcall-vote>'
    const legislator = root(rollcall).children[0].children[0].children[0]
    expect(legislator.attrs).toEqual({ 'name-id': 'A000370', 'sort-field': 'Adams', 'unaccented-name': 'Adams', party: 'D', state: 'NC', role: 'legislator' })
  })
})

describe('the spans of the elements to leave out of a hash', () => {
  const xml = '<a><updateDate>1</updateDate><b><updateDate>2</updateDate><keep>k</keep></b><dublinCore><x>y</x></dublinCore></a>'

  it('lists the start and end of every element with a named tag, at any depth', () => {
    const { spans } = parseXml(xml, { spans: ['updateDate', 'dublinCore'] })
    expect(spans.map(([s, e]) => xml.slice(s, e))).toEqual([
      '<updateDate>1</updateDate>', '<updateDate>2</updateDate>', '<dublinCore><x>y</x></dublinCore>',
    ])
  })

  it('lists none by default', () => {
    expect(parseXml(xml).root.children).toHaveLength(3)
    expect(parseXml(xml).spans).toEqual([])
  })

  it('counts positions in the text, past multi-byte characters', () => {
    const text = '<a><t>Veterans’ — </t><updateDate>1</updateDate></a>'
    const { spans } = parseXml(text, { spans: ['updateDate'] })
    expect(text.slice(spans[0][0], spans[0][1])).toBe('<updateDate>1</updateDate>')
  })
})

describe('failing closed on anything that isn\'t well-formed', () => {
  it.each([
    ['an empty document', ''],
    ['only whitespace', '  \n '],
    ['text and no element', 'this is not XML'],
    ['an unclosed element', '<a><b>text</b>'],
    ['an element cut off in a tag', '<a><b>text</b></a'],
    ['a start tag cut off', '<a><b'],
    ['mismatched tags', '<a><b>text</c></a>'],
    ['a close tag with nothing open', '</a>'],
    ['content after the root', '<a>x</a><b>y</b>'],
    ['text after the root', '<a>x</a> trailing'],
    ['text before the root', 'leading <a>x</a>'],
    ['a DOCTYPE', '<!DOCTYPE a [<!ENTITY x "y">]><a>&x;</a>'],
    ['an entity it doesn\'t know', '<a>&nbsp;</a>'],
    ['a bare ampersand', '<a>fish & chips</a>'],
    ['an unterminated entity', '<a>&amp</a>'],
    ['a numeric reference to nothing', '<a>&#xZZ;</a>'],
    ['a numeric reference past Unicode', '<a>&#99999999;</a>'],
    ['an attribute without quotes', '<a b=1>x</a>'],
    ['an unterminated attribute', '<a b="1>x</a>'],
    ['an unterminated comment', '<a><!-- x</a>'],
    ['an unterminated CDATA section', '<a><![CDATA[ x</a>'],
    ['a stray less-than in text', '<a>5 < 6</a>'],
    ['an empty tag name', '<a><></a>'],
    ['a tag name that starts with a digit', '<a><1b>x</1b></a>'],
    ['an element nested a thousand deep', '<a>'.repeat(1000) + '</a>'.repeat(1000)],
  ])('throws on %s', (_what, text) => {
    expect(() => parseXml(text)).toThrow(XmlError)
  })

  it('says what was wrong and where', () => {
    expect(() => parseXml('<a><b>text</c></a>')).toThrow(/<\/c>.*<b>|expected.*<\/b>/i)
  })
})

// A bill's own text is XML too (bill.dtd), and the renderer reads it with the same parser: it needs the text in
// order between the elements, and it must read past the DOCTYPE every one of those files opens with.
describe('reading mixed content in order (a bill\'s text)', () => {
  const ordered = (xml: string) => parseXml(xml, { ordered: true, doctype: 'skip' }).root
  const flat = (n: XmlNode): unknown[] => (n.content ?? []).map(c => (typeof c === 'string' ? c : { [c.name]: flat(c) }))

  it('keeps text and elements in document order, whitespace between them included', () => {
    const r = ordered('<a>Hello <b>big</b> <c>wide</c> world<d/>!</a>')
    expect(flat(r)).toEqual(['Hello ', { b: ['big'] }, ' ', { c: ['wide'] }, ' world', { d: [] }, '!'])
  })

  it('keeps a CDATA section and decodes entities in the text it keeps', () => {
    expect(flat(ordered('<a>x &amp; y<![CDATA[ <z> ]]>&#8212;</a>'))).toEqual(['x & y', ' <z> ', '—'])
  })

  it('has no content list unless it is asked for', () => {
    expect(parseXml('<a>x<b/></a>').root.content).toBeUndefined()
  })

  it('skips a DOCTYPE with an external id when asked, and still throws on one by default', () => {
    const xml = '<?xml version="1.0"?>\n<!DOCTYPE bill PUBLIC "-//US Congress//DTDs/bill.dtd//EN" "bill.dtd">\n<bill>x</bill>'
    expect(ordered(xml).name).toBe('bill')
    expect(() => parseXml(xml)).toThrow(XmlError)
  })

  it('never reads an internal subset, so no entity can be declared', () => {
    const xml = '<!DOCTYPE bill [<!ENTITY boom "boom">]><bill>&boom;</bill>'
    expect(() => parseXml(xml, { ordered: true, doctype: 'skip' })).toThrow(XmlError)
  })

  it('still fails closed on a second DOCTYPE, or one after the root', () => {
    expect(() => parseXml('<!DOCTYPE a SYSTEM "a.dtd"><!DOCTYPE a SYSTEM "a.dtd"><a/>', { doctype: 'skip' })).toThrow(XmlError)
    expect(() => parseXml('<a/><!DOCTYPE a SYSTEM "a.dtd">', { doctype: 'skip' })).toThrow(XmlError)
  })
})
