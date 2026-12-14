import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, act, waitFor } from '@testing-library/react'
import React from 'react'

// The summary citations switch in Settings (#570, internally "claim links"), in the AI instructions card, right under the bill summary instructions, in a box like the notification switches.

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
const { demo } = vi.hoisted(() => ({ demo: { demoMode: false, demoLocked: false } }))
vi.mock('../../context/DemoContext', () => ({ useDemo: () => demo }))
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
const GB = 1024 ** 3

// The attachment storage card (#465) sits on the Settings page between Custom fields and Labels.
function mockConfig(usage: unknown) {
  mockFetch.mockImplementation(async (path: string) => {
    if (path === '/admin/config') return { keywords: [], association_name: 'Test Org', ai_context: '', relevance_question: '', tag_taxonomy: [], matched_bills_count: 0, prioritized_bills_count: 0 }
    if (path === '/admin/custom-fields') return []
    if (path === '/bills/drafts') return { drafts: [] }
    if (path === '/attachments/usage') return usage
    throw new Error('unexpected path: ' + path)
  })
}

function renderConfig() {
  render(<UnsavedTextContext.Provider value={createUnsavedRegistry()}><Config /></UnsavedTextContext.Provider>)
}

beforeEach(() => { vi.resetAllMocks() })

describe('Config: attachment storage', () => {
  it('shows the storage card between Custom fields and Labels when attachments are on', async () => {
    mockConfig({ enabled: true, usedBytes: 2 * GB, quotaBytes: 5 * GB })
    renderConfig()
    const heading = await screen.findByRole('heading', { name: 'File attachments' })
    const custom = screen.getByRole('heading', { name: 'Custom fields' })
    const labels = screen.getByRole('heading', { name: 'Labels' })
    expect(custom.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(heading.compareDocumentPosition(labels) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getByText('2 GB of 5 GB used')).toBeInTheDocument()
  })

  it('has no storage card when attachments are off', async () => {
    mockConfig({ enabled: false, usedBytes: 0, quotaBytes: 5 * GB })
    renderConfig()
    await screen.findByRole('heading', { name: 'Labels' })
    expect(screen.queryByRole('heading', { name: 'File attachments' })).toBeNull()
  })
})

// The export's attached files (#1205): the zip builder says what it did with them, and the page tells the admin.
describe('Config: export attachment notices', () => {
  async function clickExport() {
    const btn = await screen.findByRole('button', { name: /download all data/i })
    await act(async () => { btn.click() })
  }
  const exportMock = async () => vi.mocked((await import('../../lib/exportData')).exportAllData)

  it('shows the over-limit message after an export above the limit', async () => {
    mockConfig({ enabled: true, usedBytes: 600 * 1024 ** 2, quotaBytes: 5 * GB })
    ;(await exportMock()).mockResolvedValue({ attachments: 'too-large', missing: [] })
    renderConfig()
    await clickExport()
    const { ATTACHMENTS_TOO_LARGE_MESSAGE } = await import('../../lib/exportAttachments')
    expect(await screen.findByText(ATTACHMENTS_TOO_LARGE_MESSAGE)).toBeInTheDocument()
    expect(ATTACHMENTS_TOO_LARGE_MESSAGE).toMatch(/500 MB/)
    expect(ATTACHMENTS_TOO_LARGE_MESSAGE).toMatch(/operator/i)
  })

  it('tells the admin how many files could not be downloaded', async () => {
    mockConfig({ enabled: true, usedBytes: 1, quotaBytes: 5 * GB })
    ;(await exportMock()).mockResolvedValue({ attachments: 'included', missing: [{ commentId: 'c1', name: 'a.pdf' }, { commentId: 'c2', name: 'b.pdf' }] })
    renderConfig()
    await clickExport()
    expect(await screen.findByText(/2 attached files could not be downloaded/i)).toBeInTheDocument()
    expect(screen.getByText(/attachments\/README\.txt/)).toBeInTheDocument()
  })

  it('tells the admin when the attachment total could not be read, and the files were not checked', async () => {
    mockConfig({ enabled: true, usedBytes: 1, quotaBytes: 5 * GB })
    ;(await exportMock()).mockResolvedValue({ attachments: 'unchecked', missing: [] })
    renderConfig()
    await clickExport()
    const { ATTACHMENTS_UNCHECKED_MESSAGE } = await import('../../lib/exportAttachments')
    expect(await screen.findByText(ATTACHMENTS_UNCHECKED_MESSAGE)).toBeInTheDocument()
  })

  it('words the missing-files notice without alarm, mentioning hidden comments', async () => {
    mockConfig({ enabled: true, usedBytes: 1, quotaBytes: 5 * GB })
    ;(await exportMock()).mockResolvedValue({ attachments: 'included', missing: [{ commentId: 'c1', name: 'a.pdf' }] })
    renderConfig()
    await clickExport()
    expect(await screen.findByText(/may be on a hidden comment/i)).toBeInTheDocument()
  })

  it('keeps one empty role=status container in the page before any export, filled afterward', async () => {
    mockConfig({ enabled: true, usedBytes: 1, quotaBytes: 5 * GB })
    ;(await exportMock()).mockResolvedValue({ attachments: 'too-large', missing: [] })
    renderConfig()
    const btn = await screen.findByRole('button', { name: /download all data/i })
    const region = document.querySelector('[data-testid="export-notice"]')!
    expect(region).not.toBeNull()
    expect(region.getAttribute('role')).toBe('status')
    expect(region.textContent).toBe('')
    await act(async () => { btn.click() })
    await waitFor(() => expect(document.querySelector('[data-testid="export-notice"]')).toBe(region))
    expect(region.textContent).toMatch(/500 MB/)
  })

  it('passes the flag as unknown while the config has not loaded, so files are not silently dropped', async () => {
    mockConfig({ enabled: true, usedBytes: 1, quotaBytes: 5 * GB })
    const ex = await exportMock()
    ex.mockResolvedValue({ attachments: 'off', missing: [] })
    renderConfig()
    await clickExport()
    expect(ex.mock.calls[0][2]).toEqual({ attachmentsEnabled: 'unknown' })
  })

  it('passes attachmentsEnabled true when the instance config has attachment limits', async () => {
    mockConfig({ enabled: true, usedBytes: 1, quotaBytes: 5 * GB })
    const ex = await exportMock()
    ex.mockResolvedValue({ attachments: 'included', missing: [] })
    const { ConfigContext } = await import('../../context/ConfigContext')
    render(
      <ConfigContext.Provider value={{ config: { attachments: { maxBytes: 1, maxPerComment: 10 } } as never, multiState: false, loading: false }}>
        <UnsavedTextContext.Provider value={createUnsavedRegistry()}><Config /></UnsavedTextContext.Provider>
      </ConfigContext.Provider>,
    )
    await clickExport()
    expect(ex.mock.calls[0][2]).toEqual({ attachmentsEnabled: true })
  })

  it('passes attachmentsEnabled false when the loaded config has attachments off', async () => {
    mockConfig({ enabled: false, usedBytes: 0, quotaBytes: 5 * GB })
    const ex = await exportMock()
    ex.mockResolvedValue({ attachments: 'off', missing: [] })
    const { ConfigContext } = await import('../../context/ConfigContext')
    render(
      <ConfigContext.Provider value={{ config: { attachments: null } as never, multiState: false, loading: false }}>
        <UnsavedTextContext.Provider value={createUnsavedRegistry()}><Config /></UnsavedTextContext.Provider>
      </ConfigContext.Provider>,
    )
    await clickExport()
    expect(ex.mock.calls[0][2]).toEqual({ attachmentsEnabled: false })
  })

  it('shows the file count while fetching files', async () => {
    mockConfig({ enabled: true, usedBytes: 1, quotaBytes: 5 * GB })
    const ex = await exportMock()
    let release!: () => void
    ex.mockImplementation(async (_f, onProgress) => {
      onProgress?.('attachments', 17, 18, undefined, 'Attached files 3 of 12')
      await new Promise<void>(r => { release = r })
      return { attachments: 'included', missing: [] }
    })
    renderConfig()
    await clickExport()
    expect(await screen.findByText(/Attached files 3 of 12/)).toBeInTheDocument()
    await act(async () => { release() })
  })

  it('uses the singular for one missing file', async () => {
    mockConfig({ enabled: true, usedBytes: 1, quotaBytes: 5 * GB })
    ;(await exportMock()).mockResolvedValue({ attachments: 'included', missing: [{ commentId: 'c1', name: 'a.pdf' }] })
    renderConfig()
    await clickExport()
    expect(await screen.findByText(/1 attached file could not be downloaded/i)).toBeInTheDocument()
  })

  it('shows no notice after a clean export, with attachments off, or when the builder returns nothing', async () => {
    mockConfig({ enabled: true, usedBytes: 1, quotaBytes: 5 * GB })
    const ex = await exportMock()
    for (const result of [{ attachments: 'included', missing: [] }, { attachments: 'off', missing: [] }, undefined]) {
      ex.mockReset()
      ex.mockResolvedValue(result as never)
      const { unmount } = render(<UnsavedTextContext.Provider value={createUnsavedRegistry()}><Config /></UnsavedTextContext.Provider>)
      const btn = await screen.findByRole('button', { name: /download all data/i })
      await act(async () => { btn.click() })
      await waitFor(() => expect(ex).toHaveBeenCalled())
      expect(screen.queryByText(/could not be downloaded/i)).toBeNull()
      expect(screen.queryByText(/500 MB/)).toBeNull()
      unmount()
    }
  })

  it('clears the notice when the next export starts', async () => {
    mockConfig({ enabled: true, usedBytes: 1, quotaBytes: 5 * GB })
    const ex = await exportMock()
    ex.mockResolvedValueOnce({ attachments: 'too-large', missing: [] })
    let release!: () => void
    ex.mockImplementationOnce(() => new Promise(r => { release = () => r({ attachments: 'included', missing: [] }) }))
    renderConfig()
    await clickExport()
    const { ATTACHMENTS_TOO_LARGE_MESSAGE } = await import('../../lib/exportAttachments')
    await screen.findByText(ATTACHMENTS_TOO_LARGE_MESSAGE)
    await clickExport()
    expect(screen.queryByText(ATTACHMENTS_TOO_LARGE_MESSAGE)).toBeNull()
    await act(async () => { release() })
  })
})

// The export's description (#1203) says what the zip holds: the team's setup since #1204, and attached files since #1205 when attachments are on.
describe('Config: export description', () => {
  async function renderWithAttachments(attachments: unknown) {
    const { ConfigContext } = await import('../../context/ConfigContext')
    render(
      <ConfigContext.Provider value={{ config: { attachments } as never, multiState: false, loading: false }}>
        <UnsavedTextContext.Provider value={createUnsavedRegistry()}><Config /></UnsavedTextContext.Provider>
      </ConfigContext.Provider>,
    )
    return (await screen.findByText(/Downloads a zip of every bill/)).textContent ?? ''
  }

  it("names the team's setup: roles, saved views, settings, and companion groups", async () => {
    mockConfig({ enabled: false, usedBytes: 0, quotaBytes: 5 * GB })
    const text = await renderWithAttachments(null)
    for (const part of ['roles', 'saved views', 'settings', 'companion']) expect(text).toContain(part)
  })

  it('says personal choices and full bill text stay out', async () => {
    mockConfig({ enabled: false, usedBytes: 0, quotaBytes: 5 * GB })
    const text = await renderWithAttachments(null)
    expect(text).toMatch(/personal choices/)
    expect(text).toMatch(/Full bill text/)
  })

  it('mentions attached files and the 500 MB limit when attachments are on', async () => {
    mockConfig({ enabled: true, usedBytes: 1, quotaBytes: 5 * GB })
    const text = await renderWithAttachments({ maxBytes: 1, maxPerComment: 10 })
    expect(text).toMatch(/attached files/i)
    expect(text).toMatch(/500 MB/)
    expect(text).toContain('history. Attached files come too when they total 500 MB or less; above that, the zip lists them and your operator can provide a copy. Bills')
  })

  it('says nothing about attached files when attachments are off', async () => {
    mockConfig({ enabled: false, usedBytes: 0, quotaBytes: 5 * GB })
    const text = await renderWithAttachments(null)
    expect(text).not.toMatch(/attached files/i)
    expect(text).toContain('history. Bills')
  })
})
