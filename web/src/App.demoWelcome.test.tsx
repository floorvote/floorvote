import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { fireEvent, render, screen, within, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { color } from './styles/tokens'
import { contrast, resolveColor } from './test/colorTokens'

// The dated demo's welcome screen and permanent marker (#1139), which replace
// the dismissible banner only on a demo whose config carries a demo date. Every
// dated-demo test here has a twin asserting the undated demo and the normal
// instance are unchanged.
const { demo, auth } = vi.hoisted(() => ({
  demo: { demoMode: true, demoLocked: true, settled: true },
  auth: { user: { name: 'Ada Quill', title: 'Research Lead' } as { name: string; title: string | null } | null },
}))
vi.mock('./context/DemoContext', () => ({ useDemo: () => demo }))
vi.mock('./hooks/useAuth', () => ({ useAuth: () => auth }))

import { DemoBanner } from './App'
import { ConfigContext, type AppConfig } from './context/ConfigContext'

const SEEN_KEY = 'floorvote:demo:welcomeSeen'

// Names and a date unlike the real seed's, so a literal in the copy fails.
const DATED = { associationName: 'Demo — Great Plains Compact', orgNoun: 'compact', demoBanner: 'This is a demo.', demoDate: '2025-11-20' }
const UNDATED = { associationName: 'Demo — Great Plains Compact', orgNoun: 'compact', demoBanner: 'This is a demo.' }

function renderSlot(config: Record<string, unknown> | null, container?: HTMLElement) {
  const value = { config: config as AppConfig | null, multiState: false, loading: config === null }
  return render(<ConfigContext.Provider value={value}><DemoBanner /></ConfigContext.Provider>, container ? { container } : undefined)
}

// What identifies DATED's snapshot in the stored record: its demo date and organization.
const SNAPSHOT = '2025-11-20|Demo — Great Plains Compact'
const DAY = 86_400_000
const NOW = Date.parse('2026-12-03T15:00:00Z')

/** Record that this browser closed the welcome for a snapshot, `daysAgo` real days ago. */
function markSeen(daysAgo = 0, snapshot = SNAPSHOT) {
  localStorage.setItem(SEEN_KEY, JSON.stringify({ snapshot, closedAt: Date.now() - daysAgo * DAY }))
}

/** Run `run` with every max-width media query matching, as on a phone. */
const narrowScreen = (run: () => void) => {
  const wide = window.matchMedia
  window.matchMedia = ((query: string) => ({ ...wide(query), matches: true })) as typeof window.matchMedia
  try {
    run()
  } finally {
    window.matchMedia = wide
  }
}

const marker = () => screen.queryByTestId('demo-marker')
const welcome = () => screen.queryByRole('dialog')

beforeEach(() => {
  // Only Date is faked, so the real clock's reading is fixed and testing-library's waits still run.
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  localStorage.clear()
  sessionStorage.clear()
  demo.demoMode = true
  auth.user = { name: 'Ada Quill', title: 'Research Lead' }
})
afterEach(() => {
  vi.useRealTimers()
  cleanup()
  document.getElementById('root')?.remove()
})

describe('dated demo: the welcome screen', () => {
  it('opens on a first visit and names the persona, their title, the organization, and the demo date from config', () => {
    renderSlot(DATED)
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveAccessibleName("Welcome to FloorVote, your team's platform for legislative action.")
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    const items = within(dialog).getAllByRole('listitem')
    expect(items.map((li) => li.lastElementChild!.textContent)).toEqual([
      "You're Ada Quill, Research Lead at the fictional Great Plains Compact.",
      'The bills are real, frozen at November 20, 2025.',
      'Click anything. Changes reset every few hours.',
    ])
    expect(dialog.querySelector('dl, table')).toBeNull()
  })

  it('describes itself to a screen reader with its lead and three lines, without the icon names', () => {
    renderSlot(DATED)
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveAccessibleDescription(
      'FloorVote watches state legislatures and Congress for advocacy groups, associations, and government-affairs teams. ' +
      'It finds the bills that matter to you, summarizes them in plain English, and gives your team a place to discuss and prioritize them. ' +
      "You're Ada Quill, Research Lead at the fictional Great Plains Compact. " +
      'The bills are real, frozen at November 20, 2025. ' +
      'Click anything. Changes reset every few hours.',
    )
  })

  it('opens with the navy brand strip: the wordmark, a Demo tag, and a Honey rule, none of it in the name', () => {
    renderSlot(DATED)
    const dialog = screen.getByRole('dialog')
    const strip = within(dialog).getByTestId('demo-welcome-masthead')
    expect(dialog.firstElementChild).toBe(strip)
    expect(strip.style.background).toBe(color.brandNavy)
    expect(strip.style.borderBottom).toBe(`3px solid ${color.accentAmber}`)
    expect(strip).toHaveAttribute('aria-hidden', 'true')
    expect(strip).toHaveTextContent(/^FloorVoteDemo$/)
    // White "Floor" on the navy, as in the sidebar.
    expect(within(strip).getByText('Floor').style.color).toBe(color.textOnBrand)
    expect(within(strip).getByText('Vote').style.color).toBe(color.accentAmber)
  })

  it('marks each line with its icon, hidden from screen readers', () => {
    renderSlot(DATED)
    const icons = within(screen.getByRole('dialog')).getAllByRole('listitem').map((li) => li.querySelector('.material-symbols-outlined')!)
    expect(icons.map((i) => i.textContent)).toEqual(['groups', 'gavel', 'autorenew'])
    for (const i of icons) expect(i).toHaveAttribute('aria-hidden', 'true')
  })

  it('loads every icon it draws in the page\'s icon font subset', () => {
    // index.html subsets Material Symbols by name; a missing name renders as its text.
    const html = readFileSync(resolve(__dirname, '../index.html'), 'utf8')
    const names = html.match(/icon_names=([a-z_,]+)/)![1].split(',')
    for (const n of ['groups', 'gavel', 'autorenew', 'arrow_forward']) expect(names).toContain(n)
  })

  it('reads at contrast in both color modes: the Demo tag at AA, each icon at 3:1 on its circle', () => {
    renderSlot(DATED)
    const dialog = screen.getByRole('dialog')
    const tag = within(dialog).getByText('Demo')
    const circles = within(dialog).getAllByRole('listitem').map((li) => li.querySelector<HTMLElement>('[data-testid="demo-welcome-icon"]')!)
    expect(circles).toHaveLength(3)
    for (const mode of ['light', 'dark'] as const) {
      expect(contrast(resolveColor(tag.style.color, mode), resolveColor(tag.style.background, mode)), `${mode} tag`).toBeGreaterThanOrEqual(4.5)
      for (const c of circles) {
        expect(contrast(resolveColor(c.style.color, mode), resolveColor(c.style.background, mode)), `${mode} icon`).toBeGreaterThanOrEqual(3)
      }
    }
  })

  it('has a navy "Start exploring" button with an arrow that is not part of its name', () => {
    renderSlot(DATED)
    const button = screen.getByRole('button', { name: 'Start exploring' })
    // The app's navy button (as in the feedback dialog): navy in light mode, a light navy with dark ink in dark mode.
    expect(button.style.background).toBe(color.billBadgeNavy)
    expect(button.style.color).toBe(color.textOnFill)
    const arrow = button.querySelector('.material-symbols-outlined')!
    expect(arrow).toHaveTextContent('arrow_forward')
    expect(arrow).toHaveAttribute('aria-hidden', 'true')
    for (const mode of ['light', 'dark'] as const) {
      expect(contrast(resolveColor(button.style.color, mode), resolveColor(button.style.background, mode)), mode).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('is a centered card on a desktop, with the button at the right', () => {
    renderSlot(DATED)
    const card = screen.getByRole('dialog')
    expect(screen.getByTestId('dialog-backdrop').style.alignItems).toBe('center')
    expect(card.style.width).toBe('520px')
    expect(card.style.borderRadius).toBe('12px')
    expect(card).not.toHaveClass('demo-welcome-sheet')
    expect(screen.getByRole('button', { name: 'Start exploring' }).style.width).toBe('')
  })

  it('docks to the bottom edge on a phone as a sheet: full width, top corners rounded, a full-width button, no handle', () => {
    narrowScreen(() => {
      renderSlot(DATED)
      const card = screen.getByRole('dialog')
      expect(screen.getByTestId('dialog-backdrop').style.alignItems).toBe('flex-end')
      expect(card.style.width).toBe('100%')
      expect(card.style.maxWidth).toBe('100%')
      expect(card.style.borderRadius).toBe('20px 20px 0 0')
      expect(card).toHaveClass('demo-welcome-sheet')
      // The brand strip is the sheet's top edge: nothing (no grab handle) sits above it.
      expect(card.firstElementChild).toBe(screen.getByTestId('demo-welcome-masthead'))
      expect(screen.getByRole('button', { name: 'Start exploring' }).style.width).toBe('100%')
    })
  })

  it('keeps the sheet\'s button clear of a phone\'s home indicator', () => {
    // jsdom does not load mobile.css, so pin the rule: the body's bottom padding adds the safe-area inset.
    const css = readFileSync(resolve(__dirname, 'styles/mobile.css'), 'utf8')
    expect(css).toMatch(/\.demo-welcome-sheet \.demo-welcome-body\s*\{\s*padding-bottom:\s*calc\(20px \+ env\(safe-area-inset-bottom\)\);\s*\}/)
  })

  it('scrolls inside the card on a short screen, so the button stays reachable', () => {
    renderSlot(DATED)
    const card = screen.getByRole('dialog')
    expect(card.style.overflowY).toBe('auto')
    // jsdom does not load mobile.css, so pin the class and its rule: the visible
    // viewport (100dvh), with 100vh first as the fallback, never 100vh alone,
    // which on a phone reaches under the browser's own bars.
    expect(card).toHaveClass('demo-welcome-card')
    expect(card.style.maxHeight).toBe('')
    const css = readFileSync(resolve(__dirname, 'styles/mobile.css'), 'utf8')
    expect(css).toMatch(/\.demo-welcome-card\s*\{\s*max-height:\s*calc\(100vh - 32px\);\s*max-height:\s*calc\(100dvh - 32px\);\s*\}/)
  })

  it('leaves the title out when the persona has none', () => {
    auth.user = { name: 'Ada Quill', title: null }
    renderSlot(DATED)
    expect(screen.getByRole('dialog')).toHaveTextContent("You're Ada Quill at the fictional Great Plains Compact.")
  })

  it('does not open again in this browser once closed, across sessions', () => {
    const first = renderSlot(DATED)
    fireEvent.click(screen.getByRole('button', { name: 'Start exploring' }))
    expect(welcome()).not.toBeInTheDocument()
    expect(JSON.parse(localStorage.getItem(SEEN_KEY)!)).toEqual({ snapshot: SNAPSHOT, closedAt: Date.now() })
    first.unmount()
    sessionStorage.clear() // a new session
    renderSlot(DATED)
    expect(welcome()).not.toBeInTheDocument()
    expect(marker()).toBeInTheDocument()
  })

  it('puts first focus on its primary button', () => {
    renderSlot(DATED)
    expect(screen.getByRole('button', { name: 'Start exploring' })).toHaveFocus()
  })

  it('closes on Escape and remembers it', () => {
    renderSlot(DATED)
    expect(welcome()).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(welcome()).not.toBeInTheDocument()
    expect(JSON.parse(localStorage.getItem(SEEN_KEY)!)).toEqual({ snapshot: SNAPSHOT, closedAt: Date.now() })
  })

  it('traps focus by making the page behind it inert, then returns focus to where it was', () => {
    const root = document.createElement('div')
    root.id = 'root'
    document.body.appendChild(root)
    const outside = document.createElement('button')
    outside.textContent = 'Bills'
    document.body.appendChild(outside)
    outside.focus()

    renderSlot(DATED, root)
    expect(root).toHaveAttribute('inert')
    expect(root).not.toContainElement(screen.getByRole('dialog'))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(root).not.toHaveAttribute('inert')
    expect(outside).toHaveFocus()
    outside.remove()
  })
})

describe('dated demo: when the welcome comes back', () => {
  it('stays closed for the rest of the week after the visitor closes it', () => {
    markSeen(6.9)
    renderSlot(DATED)
    expect(welcome()).not.toBeInTheDocument()
    expect(marker()).toBeInTheDocument()
  })

  it('opens again 7 days after the visitor last closed it', () => {
    markSeen(7)
    renderSlot(DATED)
    expect(welcome()).toBeInTheDocument()
  })

  it('counts the 7 days from the last close, so closing it again starts the week over', () => {
    markSeen(8)
    const first = renderSlot(DATED)
    fireEvent.click(screen.getByRole('button', { name: 'Start exploring' }))
    first.unmount()
    vi.setSystemTime(NOW + 6 * DAY)
    renderSlot(DATED)
    expect(welcome()).not.toBeInTheDocument()
  })

  it('counts real days, though the demo\'s own today never moves', () => {
    // demoOffsetDays grows by one each real day, so the display clock stays on the demo date.
    markSeen()
    const first = renderSlot({ ...DATED, demoOffsetDays: 378 })
    expect(welcome()).not.toBeInTheDocument()
    first.unmount()
    vi.setSystemTime(NOW + 7 * DAY)
    renderSlot({ ...DATED, demoOffsetDays: 385 })
    expect(welcome()).toBeInTheDocument()
  })

  it('opens again for everyone when the snapshot has a new demo date', () => {
    markSeen()
    renderSlot({ ...DATED, demoDate: '2026-02-12' })
    expect(welcome()).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Start exploring' }))
    expect(JSON.parse(localStorage.getItem(SEEN_KEY)!).snapshot).toBe('2026-02-12|Demo — Great Plains Compact')
  })

  it('opens again when the snapshot is of a different organization', () => {
    markSeen()
    renderSlot({ ...DATED, associationName: 'Demo — Ozark Rivers League' })
    expect(welcome()).toBeInTheDocument()
  })

  it('does not open again just because the demo reset', () => {
    markSeen(1)
    renderSlot({ ...DATED, demoResetAt: '2026-12-03T12:00:00.000Z' })
    expect(welcome()).not.toBeInTheDocument()
  })

  it.each([
    ['the old format', 'true'],
    ['not JSON', '{snapshot'],
    ['JSON null', 'null'],
    ['a bare number', '1796310000000'],
    ['an array', '[]'],
    ['no close time', JSON.stringify({ snapshot: SNAPSHOT })],
    ['a close time that is not a number', JSON.stringify({ snapshot: SNAPSHOT, closedAt: 'yesterday' })],
    ['a close time that is not finite', '{"snapshot":"' + SNAPSHOT + '","closedAt":1e999}'],
    ['a close time in the future', JSON.stringify({ snapshot: SNAPSHOT, closedAt: NOW + DAY })],
    ['no snapshot', JSON.stringify({ closedAt: NOW })],
  ])('treats a stored value that is %s as not seen, without throwing', (_what, stored) => {
    localStorage.setItem(SEEN_KEY, stored)
    renderSlot(DATED)
    expect(welcome()).toBeInTheDocument()
    expect(marker()).toBeInTheDocument()
  })
})

describe('dated demo: the marker', () => {

  it('shows one line naming the demo, the date of the legislative record, and where to learn more', () => {
    markSeen()
    renderSlot(DATED)
    expect(marker()).toHaveTextContent(/^Demo\. Legislative record as of November 20, 2025\. Learn more at FloorVote\.org\.$/)
    expect(marker()).not.toHaveTextContent('Viewing as')
  })

  it('shortens to fit one line on a phone, keeping the link', () => {
    markSeen()
    narrowScreen(() => {
      renderSlot(DATED)
      expect(marker()).toHaveTextContent(/^Demo\. Record as of Nov 20, 2025\. FloorVote\.org$/)
      expect(within(marker()!).getByRole('link', { name: 'FloorVote.org' })).toHaveAttribute('href', 'https://floorvote.org')
    })
  })

  // WCAG 2.5.3 (Label in Name, #1148): the visible text must be inside the accessible name.
  it('on a phone, names the button with the short sentence it shows, then what it does', () => {
    markSeen()
    narrowScreen(() => {
      renderSlot(DATED)
      const button = screen.getByTestId('demo-marker-about')
      expect(button).toHaveAccessibleName('Demo. Record as of Nov 20, 2025. About this demo')
      expect(button).toHaveAccessibleName(expect.stringContaining(button.textContent!.trim()))
      expect(button.getAttribute('aria-label')).not.toMatch(/November/)
    })
  })

  it('on a desktop, names the button with the long sentence it shows, then what it does', () => {
    markSeen()
    renderSlot(DATED)
    const button = screen.getByTestId('demo-marker-about')
    expect(button).toHaveAccessibleName('Demo. Legislative record as of November 20, 2025. About this demo')
    expect(button).toHaveAccessibleName(expect.stringContaining(button.textContent!.trim()))
  })

  // jsdom measures no layout, so pin the rules: on a phone the button's hit area
  // reaches past the strip's padding through a transparent ::after, so the strip
  // stays as thin as it is. The effective target is about 38px, mostly above the
  // text: main.app-main is positioned and later in tree order, so it covers the
  // overhang below the strip.
  describe('tap target on a phone (mobile.css)', () => {
    const css = readFileSync(resolve(__dirname, 'styles/mobile.css'), 'utf8')
    // The bodies of the @media (max-width: 768px) blocks.
    const phoneCss = (() => {
      const out: string[] = []
      const re = /@media \(max-width: 768px\)\s*\{/g
      while (re.exec(css)) {
        let depth = 1
        let i = re.lastIndex
        while (depth > 0 && i < css.length) {
          if (css[i] === '{') depth++
          else if (css[i] === '}') depth--
          i++
        }
        out.push(css.slice(re.lastIndex, i - 1))
      }
      return out.join('\n')
    })()
    const rule = (selector: string) => {
      const esc = selector.replace(/[.:()]/g, '\\$&')
      return new RegExp(`${esc}\\s*\\{([^}]*)\\}`).exec(phoneCss)?.[1]
    }

    it('makes the button a positioning context', () => {
      expect(rule('.demo-marker-about')).toMatch(/position:\s*relative/)
    })

    it('extends the target past the strip with a transparent 44px ::after (about 38px effective, mostly above the text)', () => {
      const after = rule('.demo-marker-about::after')
      expect(after).toBeDefined()
      expect(after).toMatch(/content:\s*''/)
      expect(after).toMatch(/position:\s*absolute/)
      expect(after).toMatch(/height:\s*(4[4-9]|[5-9]\d)px/)
      expect(after).toMatch(/top:\s*50%/)
      expect(after).toMatch(/translateY\(-50%\)/)
    })

    it('spans the button horizontally (left and right 0)', () => {
      const after = rule('.demo-marker-about::after')
      expect(after).toBeDefined()
      expect(after).toMatch(/left:\s*0\b/)
      expect(after).toMatch(/right:\s*0\b/)
    })

    // When the button wraps onto two lines, the ::after spans the fragments'
    // union box and overlaps the link. A positioned link paints above it, so the
    // link keeps its taps.
    it('positions the FloorVote.org link so it stacks above the button\'s ::after', () => {
      expect(rule('.demo-marker a')).toMatch(/position:\s*relative/)
    })

    it('leaves the focus ring and the strip alone', () => {
      expect(css).toMatch(/\.demo-marker-about:focus-visible\s*\{\s*outline:\s*2px solid var\(--fv-focus-ring\);\s*outline-offset:\s*2px;\s*\}/)
      expect(phoneCss).not.toMatch(/\.demo-marker\s*\{/)
    })
  })

  it('is in view while the welcome screen is still open', () => {
    renderSlot(DATED)
    expect(welcome()).toBeInTheDocument()
    expect(marker()).toBeInTheDocument()
  })

  it('links to FloorVote.org in a new tab', () => {
    markSeen()
    renderSlot(DATED)
    const link = within(marker()!).getByRole('link', { name: 'Learn more at FloorVote.org.' })
    expect(link).toHaveAttribute('href', 'https://floorvote.org')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link.getAttribute('rel')).toMatch(/noopener/)
  })

  it('is a plain container, with the link outside the button and no dismiss control', () => {
    markSeen()
    const { container } = renderSlot(DATED)
    expect(marker()!.tagName).toBe('DIV')
    expect(within(container).getAllByRole('button')).toEqual([screen.getByTestId('demo-marker-about')])
    expect(within(screen.getByTestId('demo-marker-about')).queryByRole('link')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /dismiss|close|hide/i })).not.toBeInTheDocument()
  })

  it('has a real button over "Demo." and the record sentence whose name says what it shows and what it does', () => {
    markSeen()
    renderSlot(DATED)
    const button = screen.getByRole('button', { name: 'Demo. Legislative record as of November 20, 2025. About this demo' })
    expect(button).toBe(screen.getByTestId('demo-marker-about'))
    // The whole sentence is the button, not only the word "Demo."
    expect(button).toHaveTextContent(/^Demo\. Legislative record as of November 20, 2025\.$/)
    expect(marker()).toHaveStyle({ fontSize: '14px' })
    expect(button.tagName).toBe('BUTTON')
    expect(button).toHaveAttribute('type', 'button')
  })

  it('reopens the welcome when "Demo." is clicked, and is still there after it closes again', () => {
    markSeen()
    renderSlot(DATED)
    expect(welcome()).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('demo-marker-about'))
    expect(screen.getByRole('dialog')).toHaveAccessibleName("Welcome to FloorVote, your team's platform for legislative action.")
    fireEvent.click(screen.getByRole('button', { name: 'Start exploring' }))
    expect(welcome()).not.toBeInTheDocument()
    expect(marker()).toBeInTheDocument()
  })

  it('does not reopen the welcome when the sentence is clicked', () => {
    markSeen()
    renderSlot(DATED)
    fireEvent.click(marker()!)
    expect(welcome()).not.toBeInTheDocument()
  })

  it('reopens the welcome from the keyboard and takes focus back when it closes', async () => {
    markSeen()
    renderSlot(DATED)
    const user = userEvent.setup()
    await user.tab()
    expect(screen.getByTestId('demo-marker-about')).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(welcome()).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(welcome()).not.toBeInTheDocument()
    expect(screen.getByTestId('demo-marker-about')).toHaveFocus()
    await user.keyboard(' ')
    expect(welcome()).toBeInTheDocument()
  })

  it('stays when the old banner was dismissed in this session', () => {
    markSeen()
    sessionStorage.setItem('demo-banner-dismissed', 'true')
    renderSlot(DATED)
    expect(marker()).toBeInTheDocument()
  })

  it('is not a live region, so a screen reader does not announce it again on every page', () => {
    markSeen()
    renderSlot(DATED)
    expect(marker()).toBeInTheDocument()
    const el = marker()!
    for (const node of [el, ...el.querySelectorAll('*')]) {
      expect(node).not.toHaveAttribute('aria-live')
      expect(['status', 'alert', 'log', 'marquee', 'timer']).not.toContain(node.getAttribute('role'))
    }
  })

  it('replaces the dismissible banner', () => {
    markSeen()
    renderSlot(DATED)
    expect(screen.queryByText('This is a demo.')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /dismiss/i })).not.toBeInTheDocument()
  })

  it('is a pale honey strip with normal text and a Honey rule under it', () => {
    markSeen()
    renderSlot(DATED)
    const el = marker()!
    expect(el.style.background).toBe(color.bgWarnSoft)
    expect(el.style.borderBottom).toContain('1px solid')
    expect(el.style.position).toBe('')
  })

  it('reads at AA contrast in both color modes, text and link', () => {
    markSeen()
    renderSlot(DATED)
    const el = marker()!
    const link = within(el).getByRole('link')
    for (const mode of ['light', 'dark'] as const) {
      const bg = resolveColor(el.style.background, mode)
      expect(contrast(resolveColor(el.style.color, mode), bg), `${mode} text`).toBeGreaterThanOrEqual(4.5)
      expect(contrast(resolveColor(link.style.color, mode), bg), `${mode} link`).toBeGreaterThanOrEqual(4.5)
    }
  })
})

describe('undated demo: today\'s banner, unchanged', () => {
  it('shows the banner with its Dismiss button and neither new element', () => {
    renderSlot(UNDATED)
    expect(screen.getByText('This is a demo.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /dismiss/i })).toBeInTheDocument()
    expect(welcome()).not.toBeInTheDocument()
    expect(marker()).not.toBeInTheDocument()
    expect(localStorage.getItem(SEEN_KEY)).toBeNull()
  })

  it('still dismisses for the session only', () => {
    renderSlot(UNDATED)
    fireEvent.click(screen.getByRole('button', { name: /dismiss/i }))
    expect(screen.queryByText('This is a demo.')).not.toBeInTheDocument()
    expect(sessionStorage.getItem('demo-banner-dismissed')).toBe('true')
    expect(localStorage.length).toBe(0)
  })
})

describe('a demo whose date is not a real calendar day', () => {
  it('falls back to the banner and shows neither new element', () => {
    renderSlot({ ...UNDATED, demoDate: '2026-13-45' })
    expect(screen.getByText('This is a demo.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /dismiss/i })).toBeInTheDocument()
    expect(welcome()).not.toBeInTheDocument()
    expect(marker()).not.toBeInTheDocument()
  })
})

describe('non-demo instance', () => {
  it('renders nothing, even if a demo date reached config', () => {
    demo.demoMode = false
    const { container } = renderSlot({ ...DATED })
    expect(container).toBeEmptyDOMElement()
    expect(welcome()).not.toBeInTheDocument()
    expect(localStorage.length).toBe(0)
  })

  it('renders nothing on an ordinary config', () => {
    demo.demoMode = false
    const { container } = renderSlot({ associationName: 'Great Plains Compact', orgNoun: 'compact' })
    expect(container).toBeEmptyDOMElement()
  })
})

describe('before config has loaded', () => {
  it('renders nothing on a demo, dated or not', () => {
    const { container } = renderSlot(null)
    expect(container).toBeEmptyDOMElement()
    expect(welcome()).not.toBeInTheDocument()
  })
})
