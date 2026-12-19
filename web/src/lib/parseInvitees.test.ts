import { describe, it, expect } from 'vitest'
import { parseInvitees } from './parseInvitees'

describe('parseInvitees', () => {
  it('parses a bare email with no name', () => {
    expect(parseInvitees('jane@example.com')).toEqual([
      { email: 'jane@example.com', name: undefined, raw: 'jane@example.com' },
    ])
  })

  it('parses "Name <email>"', () => {
    expect(parseInvitees('Jane Doe <jane@example.com>')).toEqual([
      { email: 'jane@example.com', name: 'Jane Doe', raw: 'Jane Doe <jane@example.com>' },
    ])
  })

  it('parses "Name, email" and "email, Name" identically (order-agnostic)', () => {
    const a = parseInvitees('Jane Doe, jane@example.com')[0]
    const b = parseInvitees('jane@example.com, Jane Doe')[0]
    expect(a.email).toBe('jane@example.com')
    expect(a.name).toBe('Jane Doe')
    expect(b.email).toBe('jane@example.com')
    expect(b.name).toBe('Jane Doe')
  })

  it('parses tab-separated spreadsheet paste in either column order', () => {
    expect(parseInvitees('Jane Doe\tjane@example.com')[0]).toMatchObject({ name: 'Jane Doe', email: 'jane@example.com' })
    expect(parseInvitees('jane@example.com\tJane Doe')[0]).toMatchObject({ name: 'Jane Doe', email: 'jane@example.com' })
  })

  it('parses a space-separated "Name email" line (no comma or tab)', () => {
    expect(parseInvitees('Jane Doe jane@example.com')[0]).toMatchObject({
      name: 'Jane Doe',
      email: 'jane@example.com',
    })
  })

  it('splits multiple lines and ignores blank lines and surrounding whitespace', () => {
    const out = parseInvitees('  jane@example.com  \n\n bob@example.com \n')
    expect(out.map(o => o.email)).toEqual(['jane@example.com', 'bob@example.com'])
  })

  it('returns rows with empty email for lines that contain no email token', () => {
    const out = parseInvitees('Just A Name')
    expect(out).toEqual([{ email: '', name: 'Just A Name', raw: 'Just A Name' }])
  })

  it('lowercases and trims the email but preserves the name case', () => {
    expect(parseInvitees('Jane Doe, JANE@Example.COM')[0]).toMatchObject({
      name: 'Jane Doe',
      email: 'jane@example.com',
    })
  })

  it('uses the first email-looking token as the email and the rest as the name', () => {
    expect(parseInvitees('Dr. Jane Q. Doe <jane@example.com>')[0]).toMatchObject({
      name: 'Dr. Jane Q. Doe',
      email: 'jane@example.com',
    })
  })

  it('emits one invitee per email when a line holds multiple emails (pasted comma list)', () => {
    const out = parseInvitees('jane@a.com, bob@b.com')
    expect(out).toEqual([
      { email: 'jane@a.com', name: undefined, raw: 'jane@a.com, bob@b.com' },
      { email: 'bob@b.com', name: undefined, raw: 'jane@a.com, bob@b.com' },
    ])
  })

  it('keeps a quoted "Last, First" name as written', () => {
    expect(parseInvitees('"Doe, Jane" <j@x.com>')[0]).toEqual({
      email: 'j@x.com',
      name: 'Doe, Jane',
      raw: '"Doe, Jane" <j@x.com>',
    })
  })

  it('strips trailing semicolons from a two-column spreadsheet paste', () => {
    const out = parseInvitees('Jane Doe\tjane@example.gov;\nBob Roe\tbob@example.gov;')
    expect(out).toEqual([
      { name: 'Jane Doe', email: 'jane@example.gov', raw: 'Jane Doe\tjane@example.gov;' },
      { name: 'Bob Roe', email: 'bob@example.gov', raw: 'Bob Roe\tbob@example.gov;' },
    ])
  })

  it('strips other stray edge punctuation (trailing period, wrapping parens)', () => {
    expect(parseInvitees('Jane Doe, jane@example.gov.')[0]).toMatchObject({ name: 'Jane Doe', email: 'jane@example.gov' })
    expect(parseInvitees('Jane Doe (jane@example.gov)')[0]).toMatchObject({ name: 'Jane Doe', email: 'jane@example.gov' })
  })

  it('splits a semicolon-separated list, with or without spaces', () => {
    expect(parseInvitees('a@example.gov;b@example.gov').map(o => o.email)).toEqual(['a@example.gov', 'b@example.gov'])
    expect(parseInvitees('a@example.gov; b@example.gov;').map(o => o.email)).toEqual(['a@example.gov', 'b@example.gov'])
  })

  it('still surfaces an unrecoverable address as an invalid row', () => {
    expect(parseInvitees('Jane Doe\tjane@example')[0]).toMatchObject({ email: '' })
  })

  it('gives a mistyped address in a list its own invalid row instead of naming the next person with it', () => {
    expect(parseInvitees('jane@examplecom; Sam Lee <sam@example.org>')).toEqual([
      { email: '', name: 'jane@examplecom', raw: 'jane@examplecom; Sam Lee <sam@example.org>' },
      { email: 'sam@example.org', name: 'Sam Lee', raw: 'jane@examplecom; Sam Lee <sam@example.org>' },
    ])
    const three = parseInvitees('Ann Roe <ann@example.org>; Jane Doe <jane@example>; Sam Lee <sam@example.org>')
    expect(three.map(p => [p.name, p.email])).toEqual([
      ['Ann Roe', 'ann@example.org'],
      ['Jane Doe jane@example', ''],
      ['Sam Lee', 'sam@example.org'],
    ])
  })

  describe('address lists copied from mail apps', () => {
    const pairs = (text: string) => parseInvitees(text).map(i => [i.name, i.email])

    it('keeps names from an Outlook To line', () => {
      expect(pairs('Jane Doe <jane@example.org>; Sam Ortiz <sam@example.org>')).toEqual([
        ['Jane Doe', 'jane@example.org'],
        ['Sam Ortiz', 'sam@example.org'],
      ])
    })

    it('keeps quoted "Last, First" names as written', () => {
      expect(pairs('"Doe, Jane" <jane@example.org>; "Ortiz, Sam" <sam@example.org>')).toEqual([
        ['Doe, Jane', 'jane@example.org'],
        ['Ortiz, Sam', 'sam@example.org'],
      ])
    })

    it('keeps unquoted "Last, First" names', () => {
      expect(pairs('Doe, Jane <jane@example.org>; Ortiz, Sam <sam@example.org>')).toEqual([
        ['Doe, Jane', 'jane@example.org'],
        ['Ortiz, Sam', 'sam@example.org'],
      ])
    })

    it('keeps names from a comma-separated Gmail or Apple Mail To line', () => {
      expect(pairs('Jane Doe <jane@example.org>, Sam Ortiz <sam@example.org>, "Roe, Bob" <bob@example.org>')).toEqual([
        ['Jane Doe', 'jane@example.org'],
        ['Sam Ortiz', 'sam@example.org'],
        ['Roe, Bob', 'bob@example.org'],
      ])
    })

    it('pairs a name line followed by an email line into one invitee', () => {
      expect(pairs('Jane Doe\njane@example.org')).toEqual([['Jane Doe', 'jane@example.org']])
      expect(pairs('Jane Doe\njane@example.org\nSam Ortiz\nsam@example.org')).toEqual([
        ['Jane Doe', 'jane@example.org'],
        ['Sam Ortiz', 'sam@example.org'],
      ])
    })

    it('strips mailto: from an address', () => {
      expect(pairs('mailto:jane@example.org')).toEqual([[undefined, 'jane@example.org']])
      expect(pairs('Jane Doe <mailto:jane@example.org>')).toEqual([['Jane Doe', 'jane@example.org']])
    })
  })

  describe('tab-separated paste with a header row', () => {
    it('maps Name, Title, and Email columns and skips the header', () => {
      const out = parseInvitees('Name\tTitle\tEmail\nJane Doe\tDirector\tjane@example.org\nSam Ortiz\tAnalyst\tsam@example.org')
      expect(out).toEqual([
        { name: 'Jane Doe', title: 'Director', email: 'jane@example.org', raw: 'Jane Doe\tDirector\tjane@example.org' },
        { name: 'Sam Ortiz', title: 'Analyst', email: 'sam@example.org', raw: 'Sam Ortiz\tAnalyst\tsam@example.org' },
      ])
    })

    it('matches headers by name in any order, with the alternate spellings', () => {
      const out = parseInvitees('E-mail\tJob Title\tFull name\njane@example.org\tDirector\tJane Doe')
      expect(out[0]).toMatchObject({ name: 'Jane Doe', title: 'Director', email: 'jane@example.org' })
      expect(parseInvitees('Position\tEmail\nChair\tj@example.org')[0]).toMatchObject({ title: 'Chair', email: 'j@example.org' })
    })

    it('combines First and Last into the name', () => {
      const out = parseInvitees('First\tLast\tEmail\nJane\tDoe\tjane@example.org')
      expect(out).toHaveLength(1)
      expect(out[0]).toMatchObject({ name: 'Jane Doe', email: 'jane@example.org' })
    })

    it('still flags a row whose email cell is not an address', () => {
      expect(parseInvitees('Name\tTitle\tEmail\nJane Doe\tDirector\t')[0]).toMatchObject({ name: 'Jane Doe', email: '' })
    })

    it('finds the email by content and joins the other cells into the name when there is no header', () => {
      const out = parseInvitees('Jane\tDoe\tjane@example.org\nSam\tOrtiz\tsam@example.org')
      expect(out.map(i => [i.name, i.email])).toEqual([
        ['Jane Doe', 'jane@example.org'],
        ['Sam Ortiz', 'sam@example.org'],
      ])
      expect(out[0].title).toBeUndefined()
    })

    it('reads a headerless full name, then a column, then the email as Name, Title, Email, the template order', () => {
      const out = parseInvitees('Jane Doe\tPolicy Director\tjane@example.org\nSam Ortiz\tAnalyst\tsam@example.org\nPat Kim\t\tpat@example.org')
      expect(out.map(i => [i.name, i.title, i.email])).toEqual([
        ['Jane Doe', 'Policy Director', 'jane@example.org'],
        ['Sam Ortiz', 'Analyst', 'sam@example.org'],
        ['Pat Kim', undefined, 'pat@example.org'],
      ])
    })

    it('still joins the cells into the name in any other headerless order', () => {
      expect(parseInvitees('jane@example.org\tJane Doe\tPolicy Director')[0]).toMatchObject({ name: 'Jane Doe Policy Director', email: 'jane@example.org' })
      expect(parseInvitees('Jane Doe\tjane@example.org\tPolicy Director')[0].title).toBeUndefined()
    })
  })

  describe('edge cases in pasted lists', () => {
    const pairs = (text: string) => parseInvitees(text).map(i => [i.name, i.email])

    it('keeps a semicolon inside a quoted name and still splits the next address', () => {
      expect(pairs('"Doe; Jane" <j@example.org>; b@example.org')).toEqual([
        ['Doe; Jane', 'j@example.org'],
        [undefined, 'b@example.org'],
      ])
    })

    it('reads bare angle addresses with no names and no phantom row', () => {
      expect(pairs('<a@example.org>; <b@example.org>;')).toEqual([
        [undefined, 'a@example.org'],
        [undefined, 'b@example.org'],
      ])
    })

    it('ignores a trailing separator after a named list', () => {
      expect(pairs('Jane Doe <a@example.org>; Sam Ortiz <b@example.org>;')).toEqual([
        ['Jane Doe', 'a@example.org'],
        ['Sam Ortiz', 'b@example.org'],
      ])
    })

    it('handles mixed semicolons and commas', () => {
      expect(pairs('Jane Doe <a@example.org>; Sam Ortiz <b@example.org>, Bob Roe <c@example.org>')).toEqual([
        ['Jane Doe', 'a@example.org'],
        ['Sam Ortiz', 'b@example.org'],
        ['Bob Roe', 'c@example.org'],
      ])
    })

    it('lowercases an uppercase address', () => {
      expect(pairs('Jane Doe <JANE@EXAMPLE.ORG>')).toEqual([['Jane Doe', 'jane@example.org']])
    })

    it('handles CRLF line endings and a trailing newline', () => {
      expect(pairs('Jane Doe\r\njane@example.org\r\nSam Ortiz <s@example.org>\r\n')).toEqual([
        ['Jane Doe', 'jane@example.org'],
        ['Sam Ortiz', 's@example.org'],
      ])
    })

    it('reads a name glued to its angle address', () => {
      expect(pairs('Jane<a@example.org>')).toEqual([['Jane', 'a@example.org']])
    })

    it('reads a "Name <email>" cell under an Email header', () => {
      expect(pairs('Name\tEmail\n\tJane Doe <jane@example.org>')).toEqual([['Jane Doe', 'jane@example.org']])
      expect(pairs('Email\njane@example.org')).toEqual([[undefined, 'jane@example.org']])
    })
  })

  describe('stray tabs at the edges of a line', () => {
    it('recognizes a header row with a trailing or leading tab', () => {
      for (const header of ['Name\tTitle\tEmail\t', '\tName\tTitle\tEmail']) {
        const lead = header.startsWith('\t') ? '\t' : ''
        const trail = header.endsWith('\t') ? '\t' : ''
        const out = parseInvitees(`${header}\n${lead}Jane Doe\tDirector\tjane@example.org${trail}`)
        expect(out).toHaveLength(1)
        expect(out[0]).toMatchObject({ name: 'Jane Doe', title: 'Director', email: 'jane@example.org' })
      }
    })

    it('keeps the comma in a name on a line with a leading tab', () => {
      expect(parseInvitees('\tDoe, Jane <j@example.org>')[0]).toMatchObject({ name: 'Doe, Jane', email: 'j@example.org' })
    })

    it('keeps a blank name cell under a header', () => {
      expect(parseInvitees('Name\tTitle\tEmail\n\tDirector\tj@example.org')[0])
        .toMatchObject({ title: 'Director', email: 'j@example.org' })
    })
  })

  describe('header with extra columns', () => {
    it('ignores an unknown column in a CSV header', () => {
      const out = parseInvitees('Name,Title,Email,Phone\nJane Doe,Director,jane@example.org,555-0100')
      expect(out).toHaveLength(1)
      expect(out[0]).toMatchObject({ name: 'Jane Doe', title: 'Director', email: 'jane@example.org' })
    })

    it('ignores an unknown column in a tabbed header, wherever it sits', () => {
      const out = parseInvitees('Phone\tName\tEmail\n555-0100\tJane Doe\tjane@example.org')
      expect(out[0]).toMatchObject({ name: 'Jane Doe', email: 'jane@example.org' })
      expect(out[0].title).toBeUndefined()
    })

    it('reads a header after a BOM, with CRLF line ends', () => {
      const out = parseInvitees('\uFEFFName,Title,Email,Phone\r\nJane Doe,Director,jane@example.org,555\r\n')
      expect(out[0]).toMatchObject({ name: 'Jane Doe', title: 'Director', email: 'jane@example.org' })
    })

    it('never reads a data row as a header, even one with a word like Phone', () => {
      expect(parseInvitees('Phone Smith, phone@example.org').map(o => [o.name, o.email])).toEqual([['Phone Smith', 'phone@example.org']])
      expect(parseInvitees('Phone,jane@example.org').map(o => [o.name, o.email])).toEqual([['Phone', 'jane@example.org']])
    })
  })
})
