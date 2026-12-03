import { describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { fontWeight } from '../../shared/tokens'

// Regression pin: DemoBanner must render nothing when config.demoBanner is
// absent, even once demoMode has resolved true — so a future tenant never
// flashes another tenant's hardcoded fallback copy while GET /config is still
// in flight. No prior test caught this: App.layout.test.tsx never sets
// demoMode true, so it would pass even if a hardcoded fallback string were
// reintroduced into DemoBanner's `text` value.
const { demo } = vi.hoisted(() => ({ demo: { demoMode: true, demoLocked: false } }))
vi.mock('./context/DemoContext', () => ({ useDemo: () => demo }))

import { DemoBanner } from './App'
import { ConfigContext, type AppConfig } from './context/ConfigContext'

function renderBanner(config: Partial<AppConfig>) {
  const value = { config: config as AppConfig, multiState: false, loading: false }
  return render(<ConfigContext.Provider value={value}><DemoBanner /></ConfigContext.Provider>)
}

describe('DemoBanner', () => {
  it('renders nothing when demoMode is true but config.demoBanner is absent', () => {
    const { container } = renderBanner({ demoBanner: undefined })
    expect(container).toBeEmptyDOMElement()
    expect(screen.queryByRole('button', { name: /dismiss/i })).not.toBeInTheDocument()
  })

  it('renders the banner text and Dismiss button when demoMode is true and demoBanner is set', () => {
    renderBanner({ demoBanner: 'This is a demo.' })
    expect(screen.getByText('This is a demo.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /dismiss/i })).toBeInTheDocument()
  })

  it('ends with a sentence that links back to FloorVote.org', () => {
    renderBanner({ demoBanner: 'This is a demo.' })
    const link = screen.getByRole('link', { name: 'FloorVote.org' })
    expect(link).toHaveAttribute('href', 'https://floorvote.org')
    // It leads back to the site most visitors came from, so it stays in the same tab.
    expect(link).not.toHaveAttribute('target')
    expect(link.parentElement?.textContent).toBe('This is a demo. Learn more at FloorVote.org.')
  })

  it('sets the link apart with the semibold token and the banner\'s own color', () => {
    renderBanner({ demoBanner: 'This is a demo.' })
    const link = screen.getByRole('link', { name: 'FloorVote.org' })
    // The link's own style: jsdom resolves `inherit` to the banner's color when computing it.
    expect(link.style.fontWeight).toBe(String(fontWeight.semibold))
    expect(link.style.color).toBe('inherit')
    expect(link.style.textDecoration).toBe('underline')
  })

  it('shows no link while the banner text is still unknown', () => {
    renderBanner({ demoBanner: undefined })
    expect(screen.queryByRole('link', { name: 'FloorVote.org' })).not.toBeInTheDocument()
  })

  it('dismisses the link with the rest of the banner', () => {
    sessionStorage.removeItem('demo-banner-dismissed')
    renderBanner({ demoBanner: 'This is a demo.' })
    fireEvent.click(screen.getByRole('button', { name: /dismiss/i }))
    expect(screen.queryByRole('link', { name: 'FloorVote.org' })).not.toBeInTheDocument()
    sessionStorage.removeItem('demo-banner-dismissed')
  })
})
