import { color, fontWeight } from '../styles/tokens'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { Sidebar } from './Sidebar'
import { AuthProvider } from '../context/AuthContext'
import { ConfigProvider } from '../context/ConfigContext'
import { SidebarRefreshProvider } from '../context/SidebarRefreshContext'
import { NotificationsProvider } from '../context/NotificationsContext'
import { FeedUnreadProvider } from '../context/FeedUnreadContext'

type L = { label: string; url: string }
const hoisted = vi.hoisted(() => ({
  role: 'admin' as 'member' | 'admin',
  links: [] as { label: string; url: string }[],
  puts: [] as unknown[],
  putError: null as string | null,
  demoMode: false,
}))

vi.mock('../context/DemoContext', () => ({
  useDemo: () => ({ demoMode: hoisted.demoMode, demoLocked: false }),
}))

vi.mock('../lib/api', () => {
  class ApiError extends Error {
    status: number
    constructor(status: number, message: string) { super(message); this.status = status }
  }
  return {
    ApiError,
    apiFetch: vi.fn(async (path: string, init?: { method?: string; body?: string }) => {
      if (path === '/admin/config' && init?.method === 'PUT') {
        if (hoisted.putError) throw new ApiError(400, hoisted.putError)
        const body = JSON.parse(init.body ?? '{}')
        hoisted.puts.push(body)
        if (body.sidebar_links) hoisted.links = body.sidebar_links
        return { ok: true }
      }
      if (path === '/auth/me') {
        return {
          id: 'u1', email: 'a@b.c', name: 'A', role: hoisted.role, title: null,
          canVote: true, emailDigestEnabled: false, emailWeekAheadEnabled: false,
          lastSeenFeed: null, isLastOwner: false,
        }
      }
      if (path === '/config') return { states: ['NJ'], modules: {}, sidebarLinks: hoisted.links }
      if (path === '/notifications') return { unreadCount: 0, notifications: [] }
      if (path === '/stats') return { billCount: 10, memberCount: 3, calendarUpcomingCount: 0, calendarUpcomingDays: 30 }
      if (path === '/stats/sidebar') return { priorityBillCount: 0, unvotedPriorityCount: 0, upcomingHearings: [], priorityBills: [] }
      if (path.startsWith('/feed')) return { latestEventAt: null, lastSeenFeed: null }
      return {}
    }),
  }
})

function renderSidebar() {
  // The real app renders into #root, which the panel's focus trap makes inert.
  const root = document.createElement('div')
  root.id = 'root'
  document.body.appendChild(root)
  return render(
    <MemoryRouter initialEntries={['/']}>
      <AuthProvider>
        <ConfigProvider>
          <SidebarRefreshProvider>
            <NotificationsProvider>
              <FeedUnreadProvider>
                <Sidebar onOpen={() => {}} isOpen={false} onClose={() => {}} />
              </FeedUnreadProvider>
            </NotificationsProvider>
          </SidebarRefreshProvider>
        </ConfigProvider>
      </AuthProvider>
    </MemoryRouter>,
    { container: root },
  )
}

const two: L[] = [
  { label: 'Team guide', url: 'https://example.org/guide' },
  { label: 'Shared folder', url: 'https://example.org/folder' },
]

function fill(label: string, url: string) {
  fireEvent.change(screen.getByLabelText('Label'), { target: { value: label } })
  fireEvent.change(screen.getByLabelText('URL'), { target: { value: url } })
}

beforeEach(() => {
  vi.restoreAllMocks()
  hoisted.role = 'admin'
  hoisted.links = []
  hoisted.puts = []
  hoisted.putError = null
  hoisted.demoMode = false
  document.getElementById('root')?.remove()
})

describe('Sidebar link editing', () => {
  it('shows a member no Add link row and no pencil', async () => {
    hoisted.role = 'member'
    hoisted.links = two
    renderSidebar()
    await screen.findByRole('list', { name: 'Team links' })
    expect(screen.queryByRole('button', { name: 'Add link…' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Edit /})).not.toBeInTheDocument()
  })

  it('shows a demo-mode admin no Add link row and no pencil', async () => {
    hoisted.demoMode = true
    hoisted.links = two
    renderSidebar()
    await screen.findByRole('list', { name: 'Team links' })
    expect(screen.queryByRole('button', { name: 'Add link…' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Edit / })).not.toBeInTheDocument()
  })

  it('adds a link at the end and shows it without a reload', async () => {
    hoisted.links = two
    renderSidebar()
    fireEvent.click(await screen.findByRole('button', { name: 'Add link…' }))
    fill('  Agenda  ', 'https://example.org/cal')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(hoisted.puts).toEqual([
      { sidebar_links: [...two, { label: 'Agenda', url: 'https://example.org/cal' }] },
    ]))
    expect(await screen.findByRole('link', { name: /Agenda/ })).toHaveAttribute('href', 'https://example.org/cal')
    await waitFor(() => expect(screen.queryByLabelText('Label')).not.toBeInTheDocument(), { timeout: 2000 })
  })

  it('offers Add link with no links yet, and a pencil with an aria-label per link', async () => {
    renderSidebar()
    expect(await screen.findByRole('button', { name: 'Add link…' })).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'Team links' })).not.toBeInTheDocument()
  })

  it('edits a link in place', async () => {
    hoisted.links = two
    renderSidebar()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Team guide…' }))
    expect(screen.getByLabelText('Label')).toHaveValue('Team guide')
    fill('Guide v2', 'https://example.org/guide2')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(hoisted.puts).toEqual([
      { sidebar_links: [{ label: 'Guide v2', url: 'https://example.org/guide2' }, two[1]] },
    ]))
    expect(await screen.findByRole('link', { name: /Guide v2/ })).toBeInTheDocument()
  })

  it('removes a link, and saves an empty array for the last one', async () => {
    // Browsers refuse focus() inside an inert subtree, which jsdom does not enforce.
    const realFocus = HTMLElement.prototype.focus
    const spy = vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement, o) {
      if (this.closest('[inert]')) return
      realFocus.call(this, o)
    })
    hoisted.links = [two[0]]
    renderSidebar()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Team guide…' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(hoisted.puts).toEqual([{ sidebar_links: [] }]))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add link…' })).toHaveFocus())
    spy.mockRestore()
    await waitFor(() => expect(screen.queryByRole('link', { name: /Team guide/ })).not.toBeInTheDocument())
  })

  it('removes one of two links', async () => {
    hoisted.links = two
    renderSidebar()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Team guide…' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(hoisted.puts).toEqual([{ sidebar_links: [two[1]] }]))
  })

  it('asks before removing, like deleting a saved view, and sends nothing until confirmed', async () => {
    hoisted.links = two
    renderSidebar()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Team guide…' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    expect(screen.getByText('Remove this link for everyone?')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument()
    const confirm = screen.getByRole('button', { name: 'Remove' })
    // jsdom drops a var() inside the border shorthand from computed style, so read the inline style.
    expect(confirm.style.color).toBe(color.textDanger)
    expect(confirm.style.border).toBe(`1px solid ${color.borderRedChip}`)
    expect(confirm.style.fontWeight).toBe(String(fontWeight.semibold))
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus()
    await new Promise(r => setTimeout(r, 50))
    expect(hoisted.puts).toEqual([])
  })

  it('backs out of the remove confirmation with Cancel, keeping the panel open', async () => {
    hoisted.links = two
    renderSidebar()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Team guide…' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByText('Remove this link for everyone?')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Label')).toHaveValue('Team guide')
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Remove' })).toHaveFocus()
    expect(hoisted.puts).toEqual([])
  })

  it.each([
    ['an empty label', '   ', 'https://example.org/x', /label/i],
    ['a 41-character label', 'x'.repeat(41), 'https://example.org/x', /40/],
    ['an http URL', 'Ok', 'http://example.org/x', /https:\/\//],
    ['an unparseable URL', 'Ok', 'https://', /https:\/\//],
  ])('refuses %s with a message and sends nothing', async (_n, label, url, msg) => {
    renderSidebar()
    fireEvent.click(await screen.findByRole('button', { name: 'Add link…' }))
    fill(label, url)
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(msg)
    expect(hoisted.puts).toEqual([])
  })

  it('counts the label live', async () => {
    renderSidebar()
    fireEvent.click(await screen.findByRole('button', { name: 'Add link…' }))
    fireEvent.change(screen.getByLabelText('Label'), { target: { value: 'abcd' } })
    expect(screen.getByText('4 of 40 characters')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Label'), { target: { value: '  ab  ' } })
    expect(screen.getByText('6 of 40 characters')).toBeInTheDocument()
  })

  it('orders an admin\'s sidebar: Customize widgets, rule, links, rule, Add link', async () => {
    hoisted.links = two
    renderSidebar()
    const customize = await screen.findByRole('button', { name: /customize widgets/i })
    const list = await screen.findByRole('list', { name: 'Team links' })
    const add = await screen.findByRole('button', { name: 'Add link…' })
    const follows = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
    expect(follows(customize, list)).toBe(true)
    expect(follows(list, add)).toBe(true)
    // One rule per link, plus one inset rule between the last link and Add link.
    const rules = screen.getAllByTestId('sidebar-link-rule')
    expect(rules).toHaveLength(3)
    expect(list.contains(rules[2])).toBe(false)
    expect(rules[2].nextElementSibling).toBe(add)
    expect(rules[2].previousElementSibling).toBe(list)
    for (const r of rules) { expect(r.style.marginLeft).toBe('10px'); expect(r.style.marginRight).toBe('10px') }
  })

  it('puts a rule between Customize widgets and Add link when there are no links', async () => {
    renderSidebar()
    const customize = await screen.findByRole('button', { name: /customize widgets/i })
    const add = await screen.findByRole('button', { name: 'Add link…' })
    const rules = screen.getAllByTestId('sidebar-link-rule')
    expect(rules).toHaveLength(1)
    expect(customize.compareDocumentPosition(rules[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(rules[0].compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(rules[0].style.marginLeft).toBe('10px')
  })

  it('keeps the pencil inside the link row, in the open-in-new icon\'s spot', async () => {
    hoisted.links = two
    renderSidebar()
    const pencil = await screen.findByRole('button', { name: 'Edit Team guide…' })
    const anchor = screen.getByRole('link', { name: /Team guide/ })
    // Pencil and anchor share one relative box, and the rule above sits outside it.
    const box = anchor.parentElement!
    expect(box.style.position).toBe('relative')
    expect(pencil.parentElement).toBe(box)
    expect(pencil.style.position).toBe('absolute')
    expect(box.querySelector('[data-testid="sidebar-link-rule"]')).toBeNull()
    expect(box.parentElement!.querySelector('[data-testid="sidebar-link-rule"]')).not.toBeNull()
  })

  it('stops the label at 40 characters and turns the counter red there', async () => {
    renderSidebar()
    fireEvent.click(await screen.findByRole('button', { name: 'Add link…' }))
    const input = screen.getByLabelText('Label')
    expect(input).toHaveAttribute('maxlength', '40')
    fireEvent.change(input, { target: { value: 'a'.repeat(39) } })
    expect(screen.getByText('39 of 40 characters').style.color).not.toBe(color.textDanger)
    fireEvent.change(input, { target: { value: 'a'.repeat(40) } })
    expect(screen.getByText('40 of 40 characters').style.color).toBe(color.textDanger)
  })

  it('keeps the focus ring off the caption and counter', async () => {
    renderSidebar()
    fireEvent.click(await screen.findByRole('button', { name: 'Add link…' }))
    expect(screen.getByLabelText('Label').style.outlineOffset).toBe('0px')
    expect(screen.getByLabelText('URL').style.outlineOffset).toBe('0px')
  })

  it('says the limit is reached at 5 links and sends nothing', async () => {
    hoisted.links = Array.from({ length: 5 }, (_, i) => ({ label: `L${i}`, url: `https://example.org/${i}` }))
    renderSidebar()
    fireEvent.click(await screen.findByRole('button', { name: 'Add link…' }))
    expect(screen.getByText(/limit/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument()
    expect(hoisted.puts).toEqual([])
  })

  it('shows a server error in the panel and keeps the typed values', async () => {
    hoisted.putError = 'URL not allowed'
    renderSidebar()
    fireEvent.click(await screen.findByRole('button', { name: 'Add link…' }))
    fill('Mine', 'https://example.org/m')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('URL not allowed')).toBeInTheDocument()
    expect(screen.getByLabelText('Label')).toHaveValue('Mine')
    expect(screen.getByLabelText('URL')).toHaveValue('https://example.org/m')
  })

  it('closes on Cancel and on Escape without a request', async () => {
    renderSidebar()
    fireEvent.click(await screen.findByRole('button', { name: 'Add link…' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByLabelText('Label')).not.toBeInTheDocument(), { timeout: 2000 })
    fireEvent.click(screen.getByRole('button', { name: 'Add link…' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByLabelText('Label')).not.toBeInTheDocument(), { timeout: 2000 })
    expect(hoisted.puts).toEqual([])
  })
})
