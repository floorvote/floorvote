import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import React from 'react'
import userEvent from '@testing-library/user-event'

// The Team discussion box on Config (#1172): a switch for each feature that saves what members write, right after Emails.

vi.mock('react-router-dom', () => ({
  useNavigate: () => vi.fn(),
  Link: ({ children, to }: { children: React.ReactNode; to: string }) =>
    React.createElement('a', { href: to }, children),
}))
vi.mock('../../lib/api', () => ({
  apiFetch: vi.fn(),
  ApiError: class ApiError extends Error {
    constructor(public status: number, message: string) { super(message) }
  },
}))
vi.mock('../../hooks/usePageTitle', () => ({ usePageTitle: () => {} }))
vi.mock('../../hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 'u1', email: 'a@b.com', name: 'Admin', role: 'admin' }, loading: false }),
}))
const { demo, patchConfig } = vi.hoisted(() => ({ demo: { demoMode: false, demoLocked: false }, patchConfig: vi.fn() }))
vi.mock('../../context/DemoContext', () => ({ useDemo: () => demo }))
vi.mock('../../context/ConfigContext', () => ({
  useConfig: () => ({ config: { states: ['RI'] }, multiState: false, loading: false, patchConfig }),
}))
vi.mock('../../components/SettingsNav', () => ({
  SettingsNav: () => React.createElement('div', { 'data-testid': 'settings-nav' }),
}))
vi.mock('../../components/ResizableTextarea', () => ({
  ResizableTextarea: ({ value, onChange, ...rest }: React.ComponentProps<'textarea'>) =>
    React.createElement('textarea', { value, onChange, ...rest }),
}))
vi.mock('../../components/HintText', () => ({
  HintText: ({ text }: { text: string }) => React.createElement('span', null, text),
}))
vi.mock('../../components/RichTextEditor', () => ({
  RichTextEditor: () => React.createElement('div', { 'data-testid': 'rich-text-editor' }),
}))
vi.mock('../../components/BillBadge', () => ({ BillBadge: () => null }))
vi.mock('../../lib/exportData', () => ({ exportAllData: vi.fn() }))

import { apiFetch } from '../../lib/api'
import { Config } from './Config'
import { createUnsavedRegistry, UnsavedTextContext } from '../../lib/unsavedText'

const mockFetch = vi.mocked(apiFetch)

const BASE_CONFIG = {
  keywords: [],
  association_name: 'Test Org',
  ai_context: '',
  relevance_question: '',
  tag_taxonomy: [] as { name: string; description?: string }[],
  matched_bills_count: 7,
  prioritized_bills_count: 3,
}

type Put = Record<string, unknown>
function mockConfig(extra: Record<string, unknown> = {}, onPut?: (body: Put) => unknown) {
  mockFetch.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === '/admin/config' && init?.method === 'PUT') {
      const body = JSON.parse(init.body as string) as Put
      if (onPut) return onPut(body)
      return {}
    }
    if (path === '/admin/config') return { ...BASE_CONFIG, ...extra }
    if (path === '/admin/custom-fields') return []
    if (path === '/bills/drafts') return { drafts: [] }
    throw new Error('unexpected path: ' + path)
  })
}

function renderConfig() {
  render(<UnsavedTextContext.Provider value={createUnsavedRegistry()}><Config /></UnsavedTextContext.Provider>)
}

const CONFIRM = 'Turn off private notes? No one will see their notes or be able to write new ones until you turn them back on. Notes already written are kept.'
const LOCKED = 'Turned off for this instance by whoever runs it. To change this, ask them.'
const toggle = () => screen.findByRole('switch', { name: 'Private notes' })
const putBodies = () => mockFetch.mock.calls
  .filter(([p, init]) => p === '/admin/config' && (init as RequestInit | undefined)?.method === 'PUT')
  .map(([, init]) => JSON.parse((init as RequestInit).body as string) as Put)

beforeEach(() => {
  vi.resetAllMocks()
  patchConfig.mockReset()
  demo.demoLocked = false
  mockConfig()
})

describe('Config: the Team discussion box', () => {
  it('comes right after Emails', async () => {
    renderConfig()
    await screen.findByRole('heading', { level: 2, name: 'Team discussion' })
    const titles = screen.getAllByRole('heading', { level: 2 }).map(h => h.textContent)
    expect(titles.indexOf('Team discussion')).toBe(titles.indexOf('Emails') + 1)
  })

  it.each([['true', { notes_enabled: true }], ['omitted', {}]])('shows private notes on when /admin/config says %s', async (_l, extra) => {
    mockConfig(extra)
    renderConfig()
    expect(await toggle()).toBeChecked()
  })

  it('asks before turning notes off, and sends nothing when cancelled', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    renderConfig()
    await userEvent.click(await toggle())
    expect(confirm).toHaveBeenCalledWith(CONFIRM)
    expect(await toggle()).toBeChecked()
    expect(putBodies()).toEqual([])
  })

  it('turns notes off when confirmed, and tells the rest of the app', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    renderConfig()
    await userEvent.click(await toggle())
    await waitFor(() => expect(putBodies()).toEqual([{ notes_enabled: false }]))
    expect(await toggle()).not.toBeChecked()
    expect(patchConfig).toHaveBeenCalledWith({ discussion: { notes: false } })
  })

  it('turns notes on at once with no confirm', async () => {
    mockConfig({ notes_enabled: false })
    const confirm = vi.spyOn(window, 'confirm')
    renderConfig()
    const sw = await toggle()
    await waitFor(() => expect(sw).not.toBeChecked())
    await userEvent.click(sw)
    await waitFor(() => expect(putBodies()).toEqual([{ notes_enabled: true }]))
    expect(confirm).not.toHaveBeenCalled()
  })

  it('puts the switch back and says so when the save fails', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    mockConfig({}, () => { throw new Error('boom') })
    renderConfig()
    await userEvent.click(await toggle())
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't save that change. Try again.")
    expect(await toggle()).toBeChecked()
  })

  it("shows no switch under the operator's lock, and says who can change it", async () => {
    mockConfig({ discussion_locked: true })
    renderConfig()
    expect(await screen.findByText(LOCKED)).toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: 'Private notes' })).toBeNull()
  })
})
