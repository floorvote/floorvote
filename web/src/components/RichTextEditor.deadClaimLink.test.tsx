// A summary citation copied from an older build links to the bare
// #fv-claim-passage placeholder, which opens nothing (#1129). The editor keeps
// its text and marks and drops the link; other links are kept.
import { describe, it, expect, beforeAll } from 'vitest'
import { render } from '@testing-library/react'
import { RichTextEditor } from './RichTextEditor'

beforeAll(() => {
  document.elementFromPoint = () => null
})

describe('RichTextEditor and dead citation links', () => {
  it('keeps the text and bold of a placeholder link, and no link', () => {
    const { container } = render(
      <RichTextEditor
        enableMentions={false}
        initialContent={'<p><a href="https://example.test/XX/s/HB12#fv-claim-passage"><strong>Notice period</strong>: Requires notice.</a> See <a href="https://example.test/other">this</a>.</p>'}
        onSubmit={() => {}}
      />,
    )
    const editor = container.querySelector('.comment-editor')!
    expect(editor.textContent).toContain('Notice period: Requires notice.')
    expect(editor.querySelector('strong')?.textContent).toBe('Notice period')
    const hrefs = [...editor.querySelectorAll('a')].map(a => a.getAttribute('href'))
    expect(hrefs).toEqual(['https://example.test/other'])
  })
})
