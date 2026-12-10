// Links in a comment (#1129). A link to the page the reader is on, such as a
// pasted summary citation (#text-…) or #comment-…, opens in place, not in a new
// tab. A link elsewhere keeps opening in a new tab. A citation saved from an
// older build, whose bare #fv-claim-passage hash opens nothing, shows as text.
import { describe, it, expect, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { CommentContent, samePageHash } from './CommentContent'

const HERE = `${window.location.origin}/XX/2027-regular-session/HB12`

function Where() {
  const loc = useLocation()
  return <output data-testid="where">{`${loc.pathname}${loc.hash}`}</output>
}

function renderComment(content: string) {
  return render(
    <MemoryRouter initialEntries={['/XX/2027-regular-session/HB12']}>
      <Routes>
        <Route path="*" element={<><CommentContent content={content} /><Where /></>} />
      </Routes>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  window.history.replaceState(null, '', '/XX/2027-regular-session/HB12')
})

describe('samePageHash', () => {
  it('is the hash of a link to this page, absolute or relative', () => {
    expect(samePageHash(`${HERE}#text-9001:10-25`)).toBe('#text-9001:10-25')
    expect(samePageHash('#comment-3')).toBe('#comment-3')
    expect(samePageHash(`${HERE}?tab=x#section-actions`)).toBe('#section-actions')
  })

  it('is null for another page, another origin, or no hash', () => {
    expect(samePageHash(`${window.location.origin}/XX/2027-regular-session/HB13#text-9001:1-2`)).toBeNull()
    expect(samePageHash('https://elsewhere.example/XX/2027-regular-session/HB12#text-9001:1-2')).toBeNull()
    expect(samePageHash(HERE)).toBeNull()
    expect(samePageHash(null)).toBeNull()
  })
})

describe('CommentContent links', () => {
  it('opens a pasted passage link to this bill in place', () => {
    renderComment(`<p><a target="_blank" rel="noopener noreferrer nofollow" href="${HERE}#text-9001:10-25"><strong>Notice period</strong>: Requires notice.</a></p>`)
    const link = screen.getByRole('link')
    const followed = fireEvent.click(link)
    expect(followed).toBe(false)
    expect(screen.getByTestId('where').textContent).toBe('/XX/2027-regular-session/HB12#text-9001:10-25')
  })

  it('opens other same-page links (#comment-…, #section-…) in place', () => {
    renderComment(`<p><a href="${HERE}#comment-7">earlier</a> and <a href="#section-actions">actions</a></p>`)
    fireEvent.click(screen.getByRole('link', { name: 'earlier' }))
    expect(screen.getByTestId('where').textContent).toBe('/XX/2027-regular-session/HB12#comment-7')
    fireEvent.click(screen.getByRole('link', { name: 'actions' }))
    expect(screen.getByTestId('where').textContent).toBe('/XX/2027-regular-session/HB12#section-actions')
  })

  it('keeps a link elsewhere opening in a new tab', () => {
    renderComment('<p><a target="_blank" href="https://elsewhere.example/page">elsewhere</a></p>')
    const link = screen.getByRole('link', { name: 'elsewhere' })
    expect(link.getAttribute('target')).toBe('_blank')
    expect(fireEvent.click(link)).toBe(true)
    expect(screen.getByTestId('where').textContent).toBe('/XX/2027-regular-session/HB12')
  })

  it('leaves a modified click to the browser, so cmd-click still opens a new tab', () => {
    renderComment(`<p><a target="_blank" href="${HERE}#text-9001:10-25">cite</a></p>`)
    expect(fireEvent.click(screen.getByRole('link'), { metaKey: true })).toBe(true)
    expect(screen.getByTestId('where').textContent).toBe('/XX/2027-regular-session/HB12')
  })

  it('shows a saved citation with the bare placeholder hash as text, keeping its bold', () => {
    const { container } = renderComment(`<p>I support the first part of this.</p><p><a target="_blank" rel="noopener noreferrer nofollow" href="${HERE}#fv-claim-passage"><strong>Notice period</strong>: Requires the clerk to post notice 10 days before the hearing.</a></p>`)
    expect(screen.queryByRole('link')).toBeNull()
    expect(container.querySelector('strong')?.textContent).toBe('Notice period')
    expect(container.textContent).toContain('Requires the clerk to post notice 10 days before the hearing.')
  })

  it('renders outside a router without crashing, links left to the browser', () => {
    render(<CommentContent content={`<p><a href="${HERE}#comment-7">earlier</a></p>`} />)
    expect(fireEvent.click(screen.getByRole('link'))).toBe(true)
  })
})
