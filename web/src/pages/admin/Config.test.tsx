import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, act, within, fireEvent, cleanup } from '@testing-library/react'
import React from 'react'
import userEvent from '@testing-library/user-event'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// Mock heavy dependencies before importing Config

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

// Stub heavy components that aren't under test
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
vi.mock('../../components/BillBadge', () => ({
  BillBadge: () => null,
}))
vi.mock('../admin/aiConfig', async () => {
  const actual = await vi.importActual<typeof import('./aiConfig')>('../admin/aiConfig')
  return {
    // Real parser: still used off the paste path (parsePastedRows' sibling),
    // so tests need actual parsing behavior rather than an always-empty stub.
    parseTagTaxonomy: actual.parseTagTaxonomy,
    centralSyncWarning: actual.centralSyncWarning,
    // Real comparison: the seed control's whole contract is that seeding a
    // blank field does NOT read as a change. A stubbed constant would make
    // every test of that behavior pass without exercising it.
    aiInstructionsChanged: actual.aiInstructionsChanged,
    configChanged: (a: Record<string, unknown>, b: Record<string, unknown>) =>
      Object.keys(a).some((k) => a[k] !== b[k]),
  }
})
vi.mock('../../lib/exportData', () => ({
  exportAllData: vi.fn(),
}))

import { buildDefaultAiContext, buildDefaultRelevanceQuestion } from '../../../../shared/aiDefaults'
import { DEFAULT_TAXONOMY, serializeTaxonomy } from '../../../../shared/taxonomy'
import { aiInstructionsChanged as actualAiInstructionsChanged } from './aiConfig'

import { apiFetch } from '../../lib/api'
const mockFetch = vi.mocked(apiFetch)

import { Config } from './Config'
import { color } from '../../styles/tokens'
import { contrast, resolveColor } from '../../test/colorTokens'

const mobileCss = readFileSync(resolve(__dirname, '../../styles/mobile.css'), 'utf8')
import { createUnsavedRegistry, UnsavedTextContext } from '../../lib/unsavedText'

function renderInRegistry(ui: React.ReactElement) {
  const reg = createUnsavedRegistry()
  render(<UnsavedTextContext.Provider value={reg}>{ui}</UnsavedTextContext.Provider>)
  return reg
}

const BASE_CONFIG = {
  keywords: [],
  association_name: 'Test Org',
  ai_context: '',
  relevance_question: '',
  tag_taxonomy: [] as { name: string; description?: string }[],
  matched_bills_count: 0,
  prioritized_bills_count: 0,
}

beforeEach(() => {
  vi.resetAllMocks()
  demo.demoLocked = false
  mockFetch.mockImplementation(async (path: string) => {
    if (path === '/admin/config') return { ...BASE_CONFIG }
    if (path === '/admin/custom-fields') return []
    if (path === '/bills/drafts') return { drafts: [] }
    throw new Error('unexpected path: ' + path)
  })
})

/**
 * Every row currently on screen in the tag table, including the trailing blank
 * the table always keeps at the end.
 */
function readTagRows(): { name: string; description: string }[] {
  const names = screen.getAllByLabelText(/^Tag name, row /) as HTMLInputElement[]
  const descriptions = screen.getAllByLabelText(/^Description, row /) as HTMLTextAreaElement[]
  return names.map((n, i) => ({ name: n.value, description: descriptions[i].value }))
}

/** The body of the last PUT to a path, parsed. */
function lastPutBody(path: string) {
  const call = [...mockFetch.mock.calls].reverse()
    .find(([p, init]) => p === path && (init as RequestInit | undefined)?.method === 'PUT')
  if (!call) throw new Error(`no PUT to ${path}`)
  return JSON.parse((call[1] as RequestInit).body as string)
}

// Override just the fields a test cares about on top of BASE_CONFIG.
function mockConfig(overrides: Partial<typeof BASE_CONFIG>) {
  mockFetch.mockImplementation(async (path: string) => {
    if (path === '/admin/config') return { ...BASE_CONFIG, ...overrides }
    if (path === '/admin/custom-fields') return []
    if (path === '/bills/drafts') return { drafts: [] }
    throw new Error('unexpected path: ' + path)
  })
}

// Helper: find the noun <select> by its unique option "Custom…"
function getNounSelect(): HTMLSelectElement {
  // The noun select has a unique option value "custom" with text "Custom…"
  const options = screen.getAllByRole('option', { name: 'Custom…' })
  return options[0].closest('select') as HTMLSelectElement
}

describe('Config — keyword intro and sync copy', () => {
  it('renders the Bill keywords intro word for word', async () => {
    render(<Config />)
    expect(await screen.findByText(
      /All bills from the sessions you follow are monitored and searchable, with their status and latest action kept current\. Bills that match the keywords below are analyzed: they have full bill text available — processed through AI for a summary, tags, and relevance score\. \(Admins can also manually select bills to be analyzed even if those bills don't match keywords\.\)/,
    )).toBeInTheDocument()
  })

  it('does not call analysis "full" anywhere on the page', async () => {
    render(<Config />)
    await screen.findByText('Bill keywords')
    expect(document.body.textContent).not.toMatch(/fully analyzed|full analysis|monitored as stubs/i)
  })
})

describe('Config — per-section loading skeleton', () => {
  it('shows section title "Bill keywords" immediately while fetch is in flight', () => {
    // Use a promise that never resolves so we can assert the pre-load DOM
    let _resolve: (v: unknown) => void
    const neverSettles = new Promise(r => { _resolve = r })
    mockFetch.mockImplementation(async (path: string) => {
      if (path === '/admin/custom-fields') return []
      if (path === '/bills/drafts') return { drafts: [] }
      // /admin/config hangs — simulates in-flight
      return neverSettles as never
    })

    render(<Config />)

    // Section title must be in the DOM synchronously (before any microtasks flush)
    expect(screen.getByText('Bill keywords')).toBeInTheDocument()

    // Silence React state-update-after-unmount noise by resolving before cleanup
    act(() => { _resolve({}) })
  })

  it('does NOT show the "No keywords configured" warning while loading', () => {
    let _resolve: (v: unknown) => void
    const neverSettles = new Promise(r => { _resolve = r })
    mockFetch.mockImplementation(async (path: string) => {
      if (path === '/admin/custom-fields') return []
      if (path === '/bills/drafts') return { drafts: [] }
      return neverSettles as never
    })

    render(<Config />)

    // The warning must NOT appear before data loads (keywords state is '' during loading)
    expect(screen.queryByText(/no keywords configured/i)).toBeNull()

    act(() => { _resolve({}) })
  })

  it('DOES show the "No keywords configured" warning after load with empty keywords', async () => {
    // Base config has keywords: [] — so the warning should appear after load
    render(<Config />)

    // After data resolves, the warning is legitimate
    await waitFor(() =>
      expect(screen.getByText(/no keywords configured/i)).toBeInTheDocument()
    )
  })
})

describe('Config — org noun select', () => {
  it('shows preset value "coalition" selected and no custom input', async () => {
    mockFetch.mockImplementation(async (path: string) => {
      if (path === '/admin/config') return { ...BASE_CONFIG, org_noun: 'coalition' }
      if (path === '/admin/custom-fields') return []
      if (path === '/bills/drafts') return { drafts: [] }
      throw new Error('unexpected path: ' + path)
    })

    render(<Config />)

    await waitFor(() => getNounSelect())
    const select = getNounSelect()
    expect(select.value).toBe('coalition')
    // No custom text input should be visible
    expect(screen.queryByPlaceholderText(/e\.g\. league, network, caucus/i)).toBeNull()
  })

  it('shows "custom" selected and pre-fills input for non-preset noun "league"', async () => {
    mockFetch.mockImplementation(async (path: string) => {
      if (path === '/admin/config') return { ...BASE_CONFIG, org_noun: 'league' }
      if (path === '/admin/custom-fields') return []
      if (path === '/bills/drafts') return { drafts: [] }
      throw new Error('unexpected path: ' + path)
    })

    render(<Config />)

    await waitFor(() => getNounSelect())
    const select = getNounSelect()
    expect(select.value).toBe('custom')

    const customInput = screen.getByPlaceholderText(/e\.g\. league, network, caucus/i) as HTMLInputElement
    expect(customInput.value).toBe('league')
    // Custom noun is length-capped to guard against pasted junk
    expect(customInput.maxLength).toBe(32)
  })

  it('does not render a "Relevance label" input', async () => {
    render(<Config />)
    await waitFor(() => getNounSelect())
    // The old field must not appear
    expect(screen.queryByPlaceholderText(/topic relevance/i)).toBeNull()
    // And the noun select must exist (confirm we're looking at the right rendered state)
    expect(getNounSelect()).toBeTruthy()
  })
})

describe('Config — owner-only Clear interactions button', () => {
  it('shows the button to a non-owner Admin but disabled', async () => {
    // useAuth is mocked as an Admin (not owner) at module scope.
    render(<Config />)
    const btn = await screen.findByRole('button', { name: 'Clear all member interactions' })
    expect(btn).toBeInTheDocument()
    expect(btn).toBeDisabled()
  })
})

describe('Config — demo gating', () => {
  it('in demo: relevance slider is draggable but Save is disabled', async () => {
    demo.demoLocked = true
    render(<Config />)
    const slider = await screen.findByRole('slider')      // the relevance range input
    expect(slider).not.toBeDisabled()
    // Scope to the New-matches section card, which holds both the slider and
    // its own Save button, so this pins the specific control under test rather
    // than any Save button on the page.
    const section = slider.closest('div')!.parentElement as HTMLElement
    const saveButton = within(section).getByRole('button', { name: /^save$/i })
    expect(saveButton).toBeDisabled()
  })

  it('in demo: disables "Save AI instructions" (covers the Tags/tag-taxonomy editor)', async () => {
    demo.demoLocked = true
    render(<Config />)
    expect(await screen.findByRole('button', { name: /save ai instructions/i })).toBeDisabled()
  })

  it('when not in demo: leaves "Save AI instructions" enabled', async () => {
    render(<Config />)
    expect(await screen.findByRole('button', { name: /save ai instructions/i })).toBeEnabled()
  })

  // A disabled button fires no pointer events, so hover handlers placed on the
  // button itself go dead in exactly the situation where the explanation is most
  // useful: a demo visitor who cannot click the control and wants to know what it
  // would do. The handlers therefore live on a wrapper element.
  it('in demo: the custom-field pin tooltip still appears on hover, though the button is disabled', async () => {
    demo.demoLocked = true
    mockFetch.mockImplementation(async (path: string) => {
      if (path === '/admin/config') return { ...BASE_CONFIG }
      if (path === '/admin/custom-fields') return [{ id: 'cf1', name: 'Coalition lead', type: 'text', pinned: false }]
      if (path === '/bills/drafts') return { drafts: [] }
      throw new Error('unexpected path: ' + path)
    })
    render(<Config />)

    const pinButton = await screen.findByText('keep')
    const button = pinButton.closest('button')!
    expect(button).toBeDisabled()

    // The wrapper carries the hover, not the dead button.
    const hoverTarget = button.parentElement!
    await act(async () => { fireEvent.mouseEnter(hoverTarget) })

    expect(await screen.findByText(/Pinned fields, when they are filled out, appear above the AI summary/i))
      .toBeInTheDocument()
  })
})

describe('Config — data export control accessibility', () => {
  it('does not announce as disabled when export is available', async () => {
    render(<Config />)
    const exportBtn = await screen.findByRole('button', { name: /download all data/i })
    expect(exportBtn).not.toHaveAttribute('aria-disabled', 'true')
  })

  it('announces aria-disabled="true" while an export is in flight', async () => {
    const { exportAllData } = await import('../../lib/exportData')
    let resolveExport: () => void
    vi.mocked(exportAllData).mockImplementation(() => new Promise((r) => { resolveExport = () => r({ attachments: 'off', missing: [] }) }))

    render(<Config />)
    const exportBtn = await screen.findByRole('button', { name: /download all data/i })
    act(() => { exportBtn.click() })

    await waitFor(() => expect(exportBtn).toHaveAttribute('aria-disabled', 'true'))

    act(() => { resolveExport() })
  })

  it('says the export is waiting on a busy database, then goes back to naming the table', async () => {
    const { exportAllData } = await import('../../lib/exportData')
    let progress: ((table: string, index: number, total: number, waitingSeconds?: number) => void) | undefined
    let resolveExport: () => void
    vi.mocked(exportAllData).mockImplementation((_format, onProgress) => {
      progress = onProgress
      return new Promise((r) => { resolveExport = () => r({ attachments: 'off', missing: [] }) })
    })

    render(<Config />)
    const exportBtn = await screen.findByRole('button', { name: /download all data/i })
    act(() => { exportBtn.click() })
    await waitFor(() => expect(progress).toBeDefined())

    act(() => { progress!('bills', 1, 30) })
    await waitFor(() => expect(exportBtn).toHaveTextContent('Exporting bills… (2/30)'))
    act(() => { progress!('bills', 1, 30, 5) })
    await waitFor(() => expect(exportBtn).toHaveTextContent('Database busy, retrying in 5s… (2/30)'))
    act(() => { progress!('bills', 1, 30) })
    await waitFor(() => expect(exportBtn).toHaveTextContent('Exporting bills… (2/30)'))

    act(() => { resolveExport() })
  })

  it('shows the waiting message over the attached-files count, then the count, then the table name', async () => {
    const { exportAllData } = await import('../../lib/exportData')
    let progress: ((table: string, index: number, total: number, waitingSeconds?: number, detail?: string) => void) | undefined
    let resolveExport: () => void
    vi.mocked(exportAllData).mockImplementation((_format, onProgress) => {
      progress = onProgress
      return new Promise((r) => { resolveExport = () => r({ attachments: 'off', missing: [] }) })
    })

    render(<Config />)
    const exportBtn = await screen.findByRole('button', { name: /download all data/i })
    act(() => { exportBtn.click() })
    await waitFor(() => expect(progress).toBeDefined())

    act(() => { progress!('attachments', 29, 30, undefined, 'Attached files 2 of 4') })
    await waitFor(() => expect(exportBtn).toHaveTextContent('Attached files 2 of 4'))
    act(() => { progress!('attachments', 29, 30, 5, 'Attached files 2 of 4') })
    await waitFor(() => expect(exportBtn).toHaveTextContent('Database busy, retrying in 5s… (30/30)'))
    act(() => { progress!('attachments', 29, 30) })
    await waitFor(() => expect(exportBtn).toHaveTextContent('Exporting attachments… (30/30)'))

    act(() => { resolveExport() })
  })

  it('shows a plain message, not the raw code, when the export gives up on an overloaded database', async () => {
    const { exportAllData } = await import('../../lib/exportData')
    vi.mocked(exportAllData).mockRejectedValue(Object.assign(new Error('database_overloaded'), { status: 503 }))

    render(<Config />)
    const exportBtn = await screen.findByRole('button', { name: /download all data/i })
    act(() => { exportBtn.click() })

    expect(await screen.findByText('The database is busy. Try the export again in a minute.')).toBeInTheDocument()
    expect(screen.queryByText('database_overloaded')).not.toBeInTheDocument()
  })

  it('announces aria-disabled="true" in demo mode (demoLocked)', async () => {
    demo.demoLocked = true
    render(<Config />)
    const exportBtn = await screen.findByRole('button', { name: /download all data/i })
    expect(exportBtn).toHaveAttribute('aria-disabled', 'true')
  })

  // The transparent, underlined format select sits inside the rounded Download
  // button, so a ring on the select would be a rectangle over a rounded fill.
  // The select keeps `outline: none` and mobile.css rings the button instead,
  // inset and in the button's own text colour (the default navy ring is under
  // 3:1 on the blue fill, and a light ring outside it would vanish on the page).
  // jsdom can't evaluate :focus-visible, so pin the class and styles.
  it('rings the Download button, not the bare format select', async () => {
    render(<Config />)
    const exportBtn = await screen.findByRole('button', { name: /download all data/i })
    const select = within(exportBtn).getByRole('combobox')
    expect(select.style.outline).toBe('none')
    expect(exportBtn).toHaveClass('export-download-button')
    expect(exportBtn.style.borderRadius).not.toBe('')
    expect(mobileCss).toMatch(/\.export-download-button:has\(>\s*select:focus-visible\)\s*\{[^}]*outline:\s*2px solid var\(--fv-text-on-fill\)[^}]*outline-offset:\s*-\d+px/)
    for (const mode of ['light', 'dark'] as const) {
      expect(contrast(resolveColor(color.textOnFill, mode), resolveColor(exportBtn.style.background, mode)), mode)
        .toBeGreaterThanOrEqual(3)
    }
  })
})

describe('Config — preset panel removed', () => {
  it('renders no preset panel and does not fetch /admin/presets', async () => {
    const paths: string[] = []
    mockFetch.mockImplementation(async (path: string) => {
      paths.push(path)
      if (path === '/admin/config') return { ...BASE_CONFIG, ai_context: undefined }
      if (path === '/admin/custom-fields') return []
      return {}
    })

    render(<Config />)
    await screen.findByText('Bill keywords')

    expect(paths).not.toContain('/admin/presets')
    expect(screen.queryByText(/Load a preset/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull()
  })

  it('shows the personalization hint when ai_context is blank and hides it once set', async () => {
    // Isolate the ai_context field: give relevance_question and tag_taxonomy real
    // values so only the Bill summary field's hint renders, not all three.
    mockFetch.mockImplementation(async (path: string) => {
      if (path === '/admin/config') return {
        ...BASE_CONFIG,
        ai_context: '',
        relevance_question: 'Custom relevance question.',
        tag_taxonomy: [{ name: 'Custom Tag' }],
      }
      if (path === '/admin/custom-fields') return []
      return {}
    })

    render(<Config />)
    expect(await screen.findByText(/Leaving this blank uses the generic instructions/)).toBeTruthy()
  })

  it('hides the personalization hint once ai_context is set', async () => {
    mockFetch.mockImplementation(async (path: string) => {
      if (path === '/admin/config') return {
        ...BASE_CONFIG,
        ai_context: 'Custom voice.',
        relevance_question: 'Custom relevance question.',
        tag_taxonomy: [{ name: 'Custom Tag' }],
      }
      if (path === '/admin/custom-fields') return []
      return {}
    })

    render(<Config />)
    await screen.findByText('AI instructions')
    expect(screen.queryByText(/Leaving this blank uses the generic instructions/)).toBeNull()
  })

  it('offers "Reset to default" rather than "Reset to preset"', async () => {
    mockFetch.mockImplementation(async (path: string) => {
      if (path === '/admin/config') return { ...BASE_CONFIG, ai_context: 'Custom voice.' }
      if (path === '/admin/custom-fields') return []
      return {}
    })

    render(<Config />)
    await screen.findByText('AI instructions')
    expect(screen.queryByText('Reset to preset')).toBeNull()
    // Only ai_context has a value here (relevance_question and tag_taxonomy
    // are blank, so those two show the "Start from default" seed instead),
    // so exactly one field shows "Reset to default" — the Bill summary
    // field. The Tags field never shows this label at all now (it says
    // "Clear all"), so this count no longer includes it the way it once did.
    expect(screen.getAllByText('Reset to default').length).toBe(1)
    expect(screen.queryByText('Clear all')).not.toBeInTheDocument()
  })
})

describe('Config heading structure', () => {
  it('exposes exactly one top-level (visually-hidden) heading naming the page', () => {
    render(<Config />)
    const h1s = screen.getAllByRole('heading', { level: 1 })
    expect(h1s).toHaveLength(1)
    expect(h1s[0]).toHaveTextContent('Settings')
  })

  it('exposes each section title as a level-2 heading', () => {
    render(<Config />)
    for (const name of ['Bill keywords', 'AI instructions', 'New matches', 'Custom fields', 'Labels', 'Additional operations']) {
      expect(screen.getByRole('heading', { level: 2, name })).toBeInTheDocument()
    }
  })
})

describe('Config New matches section', () => {
  it('explains that matches include older bills found by a keyword change or a newly added state', () => {
    render(<Config />)
    const intro = screen.getByRole('heading', { level: 2, name: 'New matches' }).nextElementSibling as HTMLElement
    expect(intro.textContent).toMatch(/newly filed bills/)
    expect(intro.textContent).toMatch(/older bills found after a keyword change or a newly added state/)
    expect(intro.textContent).toMatch(/“New matches” list on the Bills page/)
    expect(intro.textContent).toMatch(/minimum relevance score/)
  })
})

describe('Config — reset/clear undo', () => {
  it('Undo restores a field cleared with "Reset to default"', async () => {
    mockFetch.mockImplementation(async (path: string) => {
      if (path === '/admin/config') return { ...BASE_CONFIG, ai_context: 'Custom AI voice.' }
      if (path === '/admin/custom-fields') return []
      return {}
    })
    render(<Config />)

    const label = await screen.findByText('Bill summary')
    const row = label.parentElement as HTMLElement
    const textarea = (await screen.findByLabelText('Bill summary')) as HTMLTextAreaElement
    expect(textarea.value).toBe('Custom AI voice.')

    fireEvent.click(within(row).getByRole('button', { name: 'Reset to default' }))
    expect(textarea.value).toBe('')
    expect(within(row).getByRole('button', { name: 'Undo' })).toBeInTheDocument()

    fireEvent.click(within(row).getByRole('button', { name: 'Undo' }))
    expect(textarea.value).toBe('Custom AI voice.')
    expect(within(row).queryByRole('button', { name: 'Undo' })).toBeNull()
    expect(within(row).getByRole('button', { name: 'Reset to default' })).toBeInTheDocument()
  })

  it('a manual edit after Reset clears the Undo affordance', async () => {
    mockFetch.mockImplementation(async (path: string) => {
      if (path === '/admin/config') return { ...BASE_CONFIG, ai_context: 'Custom AI voice.' }
      if (path === '/admin/custom-fields') return []
      return {}
    })
    render(<Config />)

    const label = await screen.findByText('Bill summary')
    const row = label.parentElement as HTMLElement
    const textarea = (await screen.findByLabelText('Bill summary')) as HTMLTextAreaElement

    fireEvent.click(within(row).getByRole('button', { name: 'Reset to default' }))
    expect(within(row).getByRole('button', { name: 'Undo' })).toBeInTheDocument()

    fireEvent.change(textarea, { target: { value: 'Something the admin typed instead.' } })

    expect(within(row).queryByRole('button', { name: 'Undo' })).toBeNull()
    expect(within(row).getByRole('button', { name: 'Reset to default' })).toBeInTheDocument()
  })
})

describe('Config — empty keyword list confirm copy', () => {
  it('skips the preview call and warns that future bills stop being captured', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const paths: string[] = []
    mockFetch.mockImplementation(async (path: string) => {
      paths.push(path)
      if (path === '/admin/config') return { ...BASE_CONFIG }
      if (path === '/admin/custom-fields') return []
      return {}
    })

    render(<Config />)
    const saveBtn = await screen.findByRole('button', { name: /save keywords and sync/i })
    fireEvent.click(saveBtn)

    await waitFor(() => expect(confirmSpy).toHaveBeenCalled())
    expect(paths).not.toContain('/admin/keyword-resync-preview')
    const confirmMsg = confirmSpy.mock.calls[0][0] as string
    expect(confirmMsg).toMatch(/no new bills will be captured for analysis/i)
    expect(confirmMsg).toMatch(/keep their summaries/i)
    expect(confirmMsg).not.toMatch(/no bills will be added or downgraded/i)

    confirmSpy.mockRestore()
  })

  it('still shows real counts (not the empty-list copy) when removing some but not all keywords', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false)
    mockFetch.mockImplementation(async (path: string) => {
      if (path === '/admin/config') return { ...BASE_CONFIG, keywords: ['zoning', 'housing'] }
      if (path === '/admin/custom-fields') return []
      if (path === '/admin/keyword-resync-preview') return { wouldAdd: 0, wouldDemote: 2, wouldProtect: 0 }
      return {}
    })

    render(<Config />)
    await openKeywordEditor()
    fireEvent.click(await screen.findByRole('button', { name: 'Delete row 2' }))

    const saveBtn = await screen.findByRole('button', { name: /save keywords and sync/i })
    fireEvent.click(saveBtn)

    await waitFor(() => expect(confirmSpy).toHaveBeenCalled())
    const confirmMsg = confirmSpy.mock.calls[0][0] as string
    expect(confirmMsg).toMatch(/2 bills will be downgraded/i)

    confirmSpy.mockRestore()
  })
})

/**
 * Opens the keyword editor if the card is collapsed (it starts collapsed when
 * keywords are saved, and open when there are none), then waits for its first row.
 */
async function openKeywordEditor() {
  await screen.findByText('Bill keywords')
  await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull())
  const open = screen.queryByRole('button', { name: /^(Edit keywords|Show all keywords)$/ })
  if (open) fireEvent.click(open)
  return screen.findByLabelText('Keyword, row 1')
}

/** Empties the keyword table with its Clear link, then pastes `text` into the blank row. */
async function replaceKeywords(text: string) {
  const user = userEvent.setup()
  await openKeywordEditor()
  const clear = screen.queryByRole('button', { name: 'Clear' })
  if (clear) await user.click(clear)
  await user.click(await screen.findByLabelText('Keyword, row 1'))
  await user.paste(text)
}

describe('Config — keyword table', () => {
  function loadKeywords(keywords: string[]) {
    mockFetch.mockImplementation(async (path: string) => {
      if (path === '/admin/config') return { ...BASE_CONFIG, keywords }
      if (path === '/admin/custom-fields') return []
      if (path === '/admin/keyword-match-summary') return { total: 10, matched: 1, newlyMatched: 0, unmatched: 0 }
      if (path === '/admin/keyword-resync-preview') return { wouldAdd: 0, wouldDemote: 0, wouldProtect: 0 }
      return {}
    })
  }
  const rowValues = () => screen.getAllByLabelText(/^Keyword, row \d+$/).map(el => (el as HTMLInputElement).value)

  it('shows one keyword per row', async () => {
    loadKeywords(['zoning', 'housing'])
    render(<Config />)
    await openKeywordEditor()
    expect(rowValues()).toEqual(['zoning', 'housing', ''])
  })

  it('sorts A to Z from the header', async () => {
    loadKeywords(['zoning', 'Election', 'housing'])
    render(<Config />)
    await openKeywordEditor()
    fireEvent.click(screen.getByRole('button', { name: /^Keyword/ }))
    expect(rowValues()).toEqual(['Election', 'housing', 'zoning', ''])
  })

  it('flags a duplicate on its row, ignoring case', async () => {
    loadKeywords(['zoning', 'Zoning'])
    render(<Config />)
    await openKeywordEditor()
    expect(screen.getAllByText('Duplicate')).toHaveLength(2)
  })

  it('flags a keyword over the wildcard rules, but not a saved one', async () => {
    loadKeywords(['a*b*c*d*e'])
    render(<Config />)
    await openKeywordEditor()
    expect(screen.queryByText(/too many wildcards/i)).toBeNull()
    const user = userEvent.setup()
    await user.click(screen.getAllByLabelText('Keyword, row 2')[0])
    await user.type(screen.getByLabelText('Keyword, row 2'), 'w*x*y*z*q')
    expect(screen.getAllByText(/too many wildcards/i)).toHaveLength(1)
  })

  it('adds many rows from a pasted list and saves the keywords as an array', async () => {
    loadKeywords([])
    render(<Config />)
    await replaceKeywords('election\nhealth care\n')
    expect(rowValues()).toEqual(['election', 'health care', ''])
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true)
    fireEvent.click(await screen.findByRole('button', { name: /save keywords and sync/i }))
    await waitFor(() => {
      const put = mockFetch.mock.calls.find(([p, o]) => p === '/admin/config' && (o as RequestInit | undefined)?.method === 'PUT')
      expect(JSON.parse((put![1] as RequestInit).body as string)).toEqual({ keywords: ['election', 'health care'] })
    })
    confirmSpy.mockRestore()
  })

  it('lets Clear be undone, restoring the rows', async () => {
    loadKeywords(['zoning', 'housing'])
    render(<Config />)
    await openKeywordEditor()
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    expect(rowValues()).toEqual([''])
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(rowValues()).toEqual(['zoning', 'housing', ''])
  })

  it('cannot be edited in demo mode: cells read-only, no delete, no Clear', async () => {
    loadKeywords(['zoning', 'housing'])
    demo.demoLocked = true
    try {
      render(<Config />)
      await openKeywordEditor()
      expect(screen.getAllByLabelText(/^Keyword, row \d+$/)).toHaveLength(2)
      screen.getAllByLabelText(/^Keyword, row \d+$/).forEach(c => expect(c).toHaveAttribute('readonly'))
      const keywordGroup = screen.getByRole('group', { name: 'Keywords' })
      expect(within(keywordGroup).getByRole('button', { name: 'Delete row 1' })).toBeDisabled()
      expect(screen.getByRole('button', { name: 'Clear' })).toBeDisabled()
    } finally {
      demo.demoLocked = false
    }
  })

  it('sorts Z to A on a second click of the header', async () => {
    loadKeywords(['zoning', 'Election', 'housing'])
    render(<Config />)
    await openKeywordEditor()
    fireEvent.click(screen.getByRole('button', { name: /^Keyword/ }))
    fireEvent.click(screen.getByRole('button', { name: /^Keyword/ }))
    expect(rowValues()).toEqual(['zoning', 'housing', 'Election', ''])
  })

  it('keeps Save keywords disabled in demo mode', async () => {
    loadKeywords(['zoning'])
    demo.demoLocked = true
    try {
      render(<Config />)
      await openKeywordEditor()
      expect(screen.getByRole('button', { name: /save keywords and sync/i })).toBeDisabled()
    } finally {
      demo.demoLocked = false
    }
  })
})

describe('Config — match-all keyword confirm copy', () => {
  async function confirmFor(keywordsValue: string, preview: { wouldAdd: number; wouldDemote: number; wouldProtect: number }) {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false)
    mockFetch.mockImplementation(async (path: string) => {
      if (path === '/admin/config') return { ...BASE_CONFIG, keywords: ['zoning'] }
      if (path === '/admin/custom-fields') return []
      if (path === '/admin/keyword-resync-preview') return preview
      return {}
    })
    render(<Config />)
    await replaceKeywords(keywordsValue)
    fireEvent.click(await screen.findByRole('button', { name: /save keywords and sync/i }))
    await waitFor(() => expect(confirmSpy).toHaveBeenCalled())
    const msg = confirmSpy.mock.calls[0][0] as string
    confirmSpy.mockRestore()
    return msg
  }

  it('states the approximate bill count when the list is exactly *', async () => {
    const msg = await confirmFor('  *  \n\n', { wouldAdd: 1897, wouldDemote: 0, wouldProtect: 0 })
    expect(msg).toContain('Every bill in your tracked sessions will be queued for AI analysis (~1,897 bills).')
    expect(msg).not.toMatch(/additional bills will be analyzed/i)
    expect(msg).not.toMatch(/quota|budget|instance/i)
  })

  it('treats ** as match-all', async () => {
    const msg = await confirmFor('**', { wouldAdd: 12, wouldDemote: 0, wouldProtect: 0 })
    expect(msg).toContain('(~12 bills).')
  })

  it('uses the singular for one bill', async () => {
    const msg = await confirmFor('*', { wouldAdd: 1, wouldDemote: 0, wouldProtect: 0 })
    expect(msg).toContain('(~1 bill).')
  })

  it('falls through to the existing text when nothing is left to queue', async () => {
    const msg = await confirmFor('*', { wouldAdd: 0, wouldDemote: 0, wouldProtect: 0 })
    expect(msg).toBe('Save keywords? No bills will be added or downgraded.')
  })

  it('leaves the confirmation unchanged for any other list', async () => {
    const msg = await confirmFor('zoning\n*', { wouldAdd: 897, wouldDemote: 0, wouldProtect: 0 })
    expect(msg).toContain('897 additional bills will be analyzed')
    expect(msg).not.toMatch(/every bill in your tracked sessions/i)
  })
})

describe('Config — org-noun-aware tag hint', () => {
  it('uses the default org noun ("team") in the tag personalization hint', async () => {
    render(<Config />)
    expect(await screen.findByText(/keeps tags meaningful to your team's own priorities/i)).toBeInTheDocument()
  })

  it('uses a custom org noun in the tag personalization hint', async () => {
    mockFetch.mockImplementation(async (path: string) => {
      if (path === '/admin/config') return { ...BASE_CONFIG, org_noun: 'league' }
      if (path === '/admin/custom-fields') return []
      return {}
    })
    render(<Config />)
    expect(await screen.findByText(/keeps tags meaningful to your league's own priorities/i)).toBeInTheDocument()
  })
})

describe('Config — unsaved-changes guard', () => {
  it('is clean after load, dirty after an edit, and clean again after a successful save', async () => {
    mockFetch.mockImplementation(async (path: string) => {
      if (path === '/admin/config') return { ...BASE_CONFIG }
      if (path === '/admin/custom-fields') return []
      return {}
    })

    const reg = renderInRegistry(<Config />)
    const input = (await screen.findByLabelText('Group name')) as HTMLInputElement
    await waitFor(() => expect(reg.hasUnsaved()).toBe(false))

    fireEvent.change(input, { target: { value: 'New Org Name' } })
    expect(reg.hasUnsaved()).toBe(true)

    const labelsHeading = screen.getByRole('heading', { name: 'Labels' })
    const labelsSection = labelsHeading.parentElement as HTMLElement
    const saveBtn = within(labelsSection).getByRole('button', { name: /^save$/i })
    fireEvent.click(saveBtn)

    await waitFor(() => expect(reg.hasUnsaved()).toBe(false))
  })

  it('reset() restores the field to its last-saved value', async () => {
    mockFetch.mockImplementation(async (path: string) => {
      if (path === '/admin/config') return { ...BASE_CONFIG, association_name: 'Original Org' }
      if (path === '/admin/custom-fields') return []
      return {}
    })

    const reg = renderInRegistry(<Config />)
    const input = (await screen.findByLabelText('Group name')) as HTMLInputElement
    await waitFor(() => expect(input.value).toBe('Original Org'))

    fireEvent.change(input, { target: { value: 'Edited but not saved' } })
    expect(reg.hasUnsaved()).toBe(true)

    act(() => reg.resetAll())

    expect(input.value).toBe('Original Org')
    expect(reg.hasUnsaved()).toBe(false)
  })
})

describe('Config — tag taxonomy formatting', () => {
  // Same behaviour as the old blank-line-separated textarea assertion: a
  // stored tag reaches the editor with its description attached to it, and a
  // tag without one reaches it with an empty description.
  it('renders each saved tag, with its description, in its own row', async () => {
    mockConfig({
      tag_taxonomy: [
        { name: 'Elections', description: 'voting and registration' },
        { name: 'Government Records' },
      ],
    })
    renderInRegistry(<Config />)
    expect(await screen.findByLabelText('Tag name, row 1')).toHaveValue('Elections')
    expect(screen.getByLabelText('Description, row 1')).toHaveValue('voting and registration')
    expect(screen.getByLabelText('Tag name, row 2')).toHaveValue('Government Records')
    expect(screen.getByLabelText('Description, row 2')).toHaveValue('')
  })

  it('does not read as an unsaved change immediately after load', async () => {
    mockConfig({
      tag_taxonomy: [
        { name: 'Elections', description: 'voting and registration' },
        { name: 'Government Records' },
      ],
    })
    const reg = renderInRegistry(<Config />)
    await screen.findByLabelText('Tag name, row 1')
    await waitFor(() => expect(reg.hasUnsaved()).toBe(false))
  })

  // Same behaviour as the deleted chip row: how many tags there are, and which
  // ones — the names now live in input values rather than in chip text.
  it('shows how many tags the editor holds, and which', async () => {
    mockConfig({
      tag_taxonomy: [
        { name: 'Elections', description: 'voting and registration' },
        { name: 'Government Records' },
      ],
    })
    renderInRegistry(<Config />)
    expect(await screen.findByTestId('tag-count')).toHaveTextContent('2')
    expect(screen.getByLabelText('Tag name, row 1')).toHaveValue('Elections')
    expect(screen.getByLabelText('Tag name, row 2')).toHaveValue('Government Records')
  })

  it('counts a single tag as one', async () => {
    mockConfig({ tag_taxonomy: [{ name: 'Elections' }] })
    renderInRegistry(<Config />)
    expect(await screen.findByTestId('tag-count')).toHaveTextContent('1')
  })

  // Untrimmed stored data (reachable via a direct API write, a restored
  // export, or hand-set config — never through this UI) must not make the
  // snapshot disagree with the derived projection it is compared against.
  it('does not read as an unsaved change immediately after load, given untrimmed stored data', async () => {
    mockConfig({
      tag_taxonomy: [{ name: 'Elections ' }, { name: 'X', description: '   ' }],
    })
    const reg = renderInRegistry(<Config />)
    await screen.findByLabelText('Tag name, row 1')
    await waitFor(() => expect(reg.hasUnsaved()).toBe(false))
  })
})

describe('Config — AI textarea typography', () => {
  it('gives the two AI instruction editors one typographic treatment', async () => {
    mockConfig({})
    renderInRegistry(<Config />)
    // Tags is a table now, not a textarea, so it is no longer part of this set;
    // the two remaining prose editors must still match each other.
    const boxes = [
      await screen.findByLabelText('Bill summary'),
      await screen.findByLabelText('Relevance score'),
    ] as HTMLTextAreaElement[]
    for (const box of boxes) {
      expect(box.style.fontSize).toBe('12px')
      expect(box.style.lineHeight).toBe('1.5')
      expect(box.style.fontFamily).toBe('')
    }
  })
})

describe('Config — reprocess-scope modal on saving AI instructions', () => {
  // Both cases need matched_bills_count > 0 — the modal only ever shows when
  // aiInstructionsChanged() is true AND there are matched bills to reprocess.
  // With zero matched bills the decision short-circuits before the comparison
  // even runs, which would make either case pass vacuously.

  it('does NOT open the reprocess modal when the typed text is just the resolved default', async () => {
    mockConfig({ matched_bills_count: 5 })
    render(<Config />)

    const textarea = (await screen.findByLabelText('Bill summary')) as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: buildDefaultAiContext('Test Org') } })

    fireEvent.click(await screen.findByRole('button', { name: /save ai instructions/i }))

    await screen.findByText('Saved')
    expect(screen.queryByRole('dialog', { name: 'Instructions saved' })).toBeNull()
  })

  it('DOES open the reprocess modal when the typed text genuinely differs', async () => {
    mockConfig({ matched_bills_count: 5 })
    render(<Config />)

    const textarea = (await screen.findByLabelText('Bill summary')) as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: 'Focus only on bills affecting rural broadband access.' } })

    fireEvent.click(await screen.findByRole('button', { name: /save ai instructions/i }))

    await screen.findByText('Saved')
    expect(await screen.findByRole('dialog', { name: 'Instructions saved' })).toBeInTheDocument()
    // "No, just future bill texts" is the cancel-equivalent control (never one
    // of the destructive "Yes, reprocess..." actions), per ReprocessScopeModal.
    expect(screen.getByRole('button', { name: 'No, just future bill texts' })).toBeInTheDocument()
  })
})

describe('Config — start from default', () => {
  it('offers the seed only while a field is blank', async () => {
    mockConfig({})
    renderInRegistry(<Config />)
    const box = await screen.findByLabelText('Bill summary') as HTMLTextAreaElement
    expect(box.value).toBe('')

    const seeds = screen.getAllByRole('button', { name: 'Start from default' })
    expect(seeds.length).toBe(3)
  })

  it('does not offer the seed once the field has a value', async () => {
    mockConfig({ ai_context: 'custom instructions' })
    renderInRegistry(<Config />)
    await screen.findByLabelText('Bill summary')

    // Bill summary already has a value, so it shows Reset rather than the
    // seed trigger — only the other two (still-blank) fields offer to seed.
    expect(screen.getAllByRole('button', { name: 'Reset to default' }).length).toBe(1)
    expect(screen.getAllByRole('button', { name: 'Start from default' }).length).toBe(2)
  })

  it('fills the editor with the resolved default and flips to Reset', async () => {
    mockConfig({ association_name: 'Prairie Policy Alliance' })
    renderInRegistry(<Config />)
    const box = await screen.findByLabelText('Bill summary') as HTMLTextAreaElement

    fireEvent.click(screen.getAllByRole('button', { name: 'Start from default' })[0])

    expect(box.value).toBe(buildDefaultAiContext('Prairie Policy Alliance'))
    expect(box.value).toContain('Prairie Policy Alliance')
    expect(screen.getAllByRole('button', { name: 'Reset to default' }).length).toBe(1)
  })

  // Same behaviour as the old "seeds in the editor's own serialization": the
  // seed puts the canonical default list into the editor, entry for entry.
  it('seeds the taxonomy one row per default tag', async () => {
    mockConfig({})
    renderInRegistry(<Config />)
    await screen.findByLabelText('Tag name, row 1')

    fireEvent.click(screen.getAllByRole('button', { name: 'Start from default' })[2])

    expect(screen.getByTestId('tag-count')).toHaveTextContent(String(DEFAULT_TAXONOMY.length))
    // Plus the trailing blank the table always keeps at the end to type into.
    expect(readTagRows()).toEqual([
      ...DEFAULT_TAXONOMY.map(t => ({ name: t.name, description: t.description ?? '' })),
      { name: '', description: '' },
    ])
  })

  it('falls back to the placeholder name when none is configured', async () => {
    mockConfig({ association_name: '' })
    renderInRegistry(<Config />)
    const box = await screen.findByLabelText('Relevance score') as HTMLTextAreaElement

    fireEvent.click(screen.getAllByRole('button', { name: 'Start from default' })[1])

    expect(box.value).toBe(buildDefaultRelevanceQuestion(''))
  })

  it('renders the seed disabled on a demo tenant', async () => {
    demo.demoLocked = true
    mockConfig({})
    renderInRegistry(<Config />)
    await screen.findByLabelText('Bill summary')

    const seeds = screen.queryAllByRole('button', { name: 'Start from default' })
    expect(seeds.length).toBe(3)
    for (const btn of seeds) {
      expect((btn as HTMLButtonElement).disabled).toBe(true)
    }
  })

  it('shows Undo rather than the seed straight after a reset', async () => {
    mockConfig({ ai_context: 'custom instructions' })
    renderInRegistry(<Config />)
    await screen.findByLabelText('Bill summary')

    fireEvent.click(screen.getAllByRole('button', { name: 'Reset to default' })[0])

    expect(screen.getAllByRole('button', { name: 'Undo' }).length).toBe(1)
    expect(screen.queryAllByRole('button', { name: 'Start from default' }).length).toBe(2)
  })
})

describe('Config — seeded defaults round-trip', () => {
  it('reloads seeded tags identically and reports no change', async () => {
    const user = userEvent.setup()
    mockConfig({})
    renderInRegistry(<Config />)
    await screen.findByLabelText('Tag name, row 1')

    fireEvent.click(screen.getAllByRole('button', { name: 'Start from default' })[2])
    const seeded = readTagRows()

    // What the save actually sends — read from the real PUT body, not a
    // reimplementation of rowsToTaxonomy's filter/trim/map — and what the API
    // would hand back on the next load.
    await user.click(screen.getByRole('button', { name: 'Save AI instructions' }))
    const sent = lastPutBody('/admin/config').tag_taxonomy
    expect(sent).toEqual(DEFAULT_TAXONOMY)

    cleanup()
    mockConfig({ tag_taxonomy: sent })
    const reg = renderInRegistry(<Config />)
    await screen.findByLabelText('Tag name, row 1')

    expect(readTagRows()).toEqual(seeded)
    await waitFor(() => expect(reg.hasUnsaved()).toBe(false))
  })

  it('does not treat a seeded-but-unedited field as a change', () => {
    const blank = {
      aiContext: '',
      relevanceQuestion: '',
      tagTaxonomy: '',
    }
    const seeded = {
      aiContext: buildDefaultAiContext('Test Org'),
      relevanceQuestion: buildDefaultRelevanceQuestion('Test Org'),
      tagTaxonomy: serializeTaxonomy(DEFAULT_TAXONOMY),
    }
    expect(actualAiInstructionsChanged(blank, seeded, 'Test Org')).toBe(false)
  })

  it('still treats an edit to seeded text as a change', () => {
    const seeded = {
      aiContext: buildDefaultAiContext('Test Org'),
      relevanceQuestion: '',
      tagTaxonomy: '',
    }
    const edited = { ...seeded, aiContext: seeded.aiContext + '\n\nAlways mention rural impact.' }
    expect(actualAiInstructionsChanged(seeded, edited, 'Test Org')).toBe(true)
  })
})

describe('Config — tag taxonomy table', () => {
  async function saveAi(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole('button', { name: 'Save AI instructions' }))
  }

  it('renders stored tags as table rows, not a textarea', async () => {
    mockConfig({ tag_taxonomy: [{ name: 'Elections', description: 'voting' }] })
    renderInRegistry(<Config />)
    expect(await screen.findByLabelText('Tag name, row 1')).toHaveValue('Elections')
    expect(screen.getByLabelText('Description, row 1')).toHaveValue('voting')
  })

  it('labels the Tags field\'s reset control "Clear all", not "Reset to default"', async () => {
    // Unlike aiContext/relevanceQuestion, whose default is a real generic
    // prompt ("Reset to default" describes what happens there), the Tags
    // field is a table: the control empties every row and what the admin
    // sees is an empty table. "Clear all" says that; "Reset to default"
    // would not. A revert of this label alone must fail this test even
    // though the other two fields keep saying "Reset to default".
    mockConfig({ tag_taxonomy: [{ name: 'Elections' }] })
    renderInRegistry(<Config />)
    await screen.findByLabelText('Tag name, row 1')
    // #config-tags-label's parent is the flex row holding the "Tags" label
    // and its reset control, side by side.
    const row = document.getElementById('config-tags-label')!.parentElement as HTMLElement
    expect(within(row).getByRole('button', { name: 'Clear all' })).toBeInTheDocument()
    expect(within(row).queryByRole('button', { name: 'Reset to default' })).not.toBeInTheDocument()
  })

  it('shows the tag count in a pill beside the label', async () => {
    mockConfig({ tag_taxonomy: [{ name: 'Elections' }, { name: 'Housing' }] })
    renderInRegistry(<Config />)
    expect(await screen.findByTestId('tag-count')).toHaveTextContent('2')
  })

  it('does not count the trailing blank row', async () => {
    mockConfig({ tag_taxonomy: [{ name: 'Elections' }] })
    renderInRegistry(<Config />)
    expect(await screen.findByTestId('tag-count')).toHaveTextContent('1')
  })

  it('saves a taxonomy with the nameless rows dropped', async () => {
    const user = userEvent.setup()
    mockConfig({ tag_taxonomy: [{ name: 'Elections' }] })
    renderInRegistry(<Config />)
    await user.type(await screen.findByLabelText('Description, row 2'), 'orphaned')
    await saveAi(user)
    expect(lastPutBody('/admin/config').tag_taxonomy).toEqual([{ name: 'Elections' }])
  })

  it('saves null when every row is blank', async () => {
    const user = userEvent.setup()
    mockConfig({ tag_taxonomy: [{ name: 'Elections' }] })
    renderInRegistry(<Config />)
    await user.clear(await screen.findByLabelText('Tag name, row 1'))
    await saveAi(user)
    expect(lastPutBody('/admin/config').tag_taxonomy).toBeNull()
  })

  it('does not offer a reprocess after a pure reorder', async () => {
    const user = userEvent.setup()
    mockConfig({
      tag_taxonomy: [{ name: 'Elections' }, { name: 'Housing' }],
      matched_bills_count: 12,
    })
    renderInRegistry(<Config />)
    await user.click(await screen.findByLabelText('Tag name, row 1'))
    await user.keyboard('{Alt>}{ArrowDown}{/Alt}')
    await saveAi(user)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  // Warn, don't block: the spec's central decision about tag problems. A
  // duplicate cannot corrupt the prompt (the taxonomy reaches the model as an
  // enum), so a warning must never stand between an admin and their save.
  it('leaves Save enabled while a duplicate-tag warning is showing', async () => {
    mockConfig({ tag_taxonomy: [{ name: 'Elections' }, { name: 'elections' }] })
    renderInRegistry(<Config />)
    await screen.findByLabelText('Tag name, row 1')
    expect(screen.getAllByText('Duplicate')).toHaveLength(2)
    expect(screen.getByRole('button', { name: 'Save AI instructions' })).not.toBeDisabled()
  })

  // The mirror image of "a pure reorder offers no reprocess": storage keeps
  // editor order, so a reorder IS an unsaved change and must not be silently
  // discarded by a navigation away. Only aiInstructionsChanged ignores order.
  it('marks the page dirty after a pure reorder', async () => {
    const user = userEvent.setup()
    mockConfig({ tag_taxonomy: [{ name: 'Elections' }, { name: 'Housing' }] })
    const reg = renderInRegistry(<Config />)
    await screen.findByLabelText('Tag name, row 1')
    await waitFor(() => expect(reg.hasUnsaved()).toBe(false))

    await user.click(screen.getByLabelText('Tag name, row 1'))
    await user.keyboard('{Alt>}{ArrowDown}{/Alt}')

    expect(screen.getByLabelText('Tag name, row 1')).toHaveValue('Housing')
    expect(reg.hasUnsaved()).toBe(true)
  })

  // The seed control shows whenever no row has a name — including when a row
  // holds a typed description the table is flagging "Needs a name". Seeding
  // overwrites every row, so it has to be undoable.
  it('Undo restores a typed orphan description destroyed by the seed', async () => {
    const user = userEvent.setup()
    mockConfig({})
    renderInRegistry(<Config />)
    await user.type(await screen.findByLabelText('Description, row 1'), 'municipal broadband')
    expect(screen.getByText('Needs a name')).toBeInTheDocument()

    fireEvent.click(screen.getAllByRole('button', { name: 'Start from default' })[2])
    expect(screen.getByTestId('tag-count')).toHaveTextContent(String(DEFAULT_TAXONOMY.length))

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(screen.getByLabelText('Description, row 1')).toHaveValue('municipal broadband')
  })

  it('still offers a reprocess when a description actually changes', async () => {
    const user = userEvent.setup()
    mockConfig({
      tag_taxonomy: [{ name: 'Elections', description: 'voting' }],
      matched_bills_count: 12,
    })
    renderInRegistry(<Config />)
    await user.type(await screen.findByLabelText('Description, row 1'), ' and canvassing')
    await saveAi(user)
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
  })
})

describe('Config — tag taxonomy header sort', () => {
  function sortButton() {
    // Accessible name now leads with the visible "Tag" text — see
    // TagTaxonomyTable's Label-in-Name fix.
    return screen.getByRole('button', { name: /^Tag,/i })
  }

  async function saveAi(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole('button', { name: 'Save AI instructions' }))
  }

  // This proves the wiring — that a sort reaches configChanged's dirty
  // check at all — not the comparator's order-sensitivity itself. That's
  // pinned separately, and more directly, by the "configChanged — taxonomy
  // order" block in aiConfig.test.ts; do not mistake this test for proof of
  // the comparator.
  it('marks the page dirty', async () => {
    const user = userEvent.setup()
    mockConfig({ tag_taxonomy: [{ name: 'Zoning' }, { name: 'Elections' }] })
    const reg = renderInRegistry(<Config />)
    await screen.findByLabelText('Tag name, row 1')
    await waitFor(() => expect(reg.hasUnsaved()).toBe(false))

    await user.click(sortButton())

    expect(screen.getByLabelText('Tag name, row 1')).toHaveValue('Elections')
    expect(reg.hasUnsaved()).toBe(true)
  })

  it('does not open the reprocess dialog on save — the payoff of the order-insensitive comparison', async () => {
    const user = userEvent.setup()
    mockConfig({
      tag_taxonomy: [{ name: 'Zoning' }, { name: 'Elections' }],
      matched_bills_count: 12,
    })
    renderInRegistry(<Config />)
    await screen.findByLabelText('Tag name, row 1')

    await user.click(sortButton())
    await saveAi(user)

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('offers Undo after sorting, and clicking it restores the pre-sort order', async () => {
    const user = userEvent.setup()
    mockConfig({ tag_taxonomy: [{ name: 'Zoning' }, { name: 'Elections' }] })
    renderInRegistry(<Config />)
    await screen.findByLabelText('Tag name, row 1')

    await user.click(sortButton())
    expect(screen.getByLabelText('Tag name, row 1')).toHaveValue('Elections')

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(screen.getByLabelText('Tag name, row 1')).toHaveValue('Zoning')
  })

  // A second header click has no gate on it the way "Start from default" and
  // "Reset to default" do (renderResetControl swaps them for Undo once a
  // value is captured, so those two can never fire twice in a row) — the
  // sort button stays on screen and clickable after it fires. Capturing the
  // undo value unconditionally on every sort would let a second click
  // overwrite the hand-curated original order with the already-sorted one.
  it('two consecutive header clicks then Undo restores the ORIGINAL order, not the first sort', async () => {
    const user = userEvent.setup()
    mockConfig({ tag_taxonomy: [{ name: 'Mango' }, { name: 'Apple' }, { name: 'Zebra' }] })
    renderInRegistry(<Config />)
    await screen.findByLabelText('Tag name, row 1')

    await user.click(sortButton()) // -> Apple, Mango, Zebra (ascending)
    expect(screen.getByLabelText('Tag name, row 1')).toHaveValue('Apple')
    await user.click(sortButton()) // -> Zebra, Mango, Apple (descending)
    expect(screen.getByLabelText('Tag name, row 1')).toHaveValue('Zebra')

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    // Must be the hand-curated original, not the first (ascending) sort.
    expect(screen.getByLabelText('Tag name, row 1')).toHaveValue('Mango')
    expect(screen.getByLabelText('Tag name, row 2')).toHaveValue('Apple')
    expect(screen.getByLabelText('Tag name, row 3')).toHaveValue('Zebra')
  })

  // The same unconditional-capture bug also destroys a "Start from default"
  // undo value — including a half-typed orphan description — the moment a
  // sort runs afterward, since both write into the same undoValues.tagTaxonomy
  // slot.
  it('"Start from default" then a header click then Undo restores what the seed replaced', async () => {
    const user = userEvent.setup()
    mockConfig({})
    renderInRegistry(<Config />)
    await user.type(await screen.findByLabelText('Description, row 1'), 'municipal broadband')
    expect(screen.getByText('Needs a name')).toBeInTheDocument()

    fireEvent.click(screen.getAllByRole('button', { name: 'Start from default' })[2])
    expect(screen.getByTestId('tag-count')).toHaveTextContent(String(DEFAULT_TAXONOMY.length))

    await user.click(sortButton())

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(screen.getByLabelText('Description, row 1')).toHaveValue('municipal broadband')
  })
})

// The same outcome matrix the tag table and saved views carry, asserting the
// resulting ORDER rather than counting indicator elements. Counting is what let
// two bugs survive here for as long as they did: the line renders in the right
// place, and only the result is wrong.
describe('Config — custom fields drag-to-reorder', () => {
  const FIELDS = [
    { id: 'a', name: 'Alpha', type: 'text', pinned: false },
    { id: 'b', name: 'Bravo', type: 'text', pinned: false },
    { id: 'c', name: 'Charlie', type: 'text', pinned: false },
  ]

  function mockFields() {
    mockFetch.mockImplementation(async (path: string) => {
      if (path === '/admin/config') return { ...BASE_CONFIG }
      if (path === '/admin/custom-fields') return FIELDS.map(f => ({ ...f }))
      if (path === '/admin/custom-fields/reorder') return {}
      if (path === '/bills/drafts') return { drafts: [] }
      throw new Error('unexpected path: ' + path)
    })
  }

  async function setup() {
    mockFields()
    render(<Config />)
    await screen.findByText('Alpha')
  }

  /** The field row: the flex div holding the grip, the name and the controls. */
  const row = (name: string) => screen.getByText(name).closest('div') as HTMLElement
  /** The grip is the only ⠿ inside a row. */
  const grip = (name: string) => within(row(name)).getByText('⠿')
  /** The append-at-end drop zone: the last child of the bordered list container. */
  const tail = () => row('Alpha').parentElement!.parentElement!.lastElementChild as HTMLElement

  /** Field names in DOM order. */
  function order() {
    return ['Alpha', 'Bravo', 'Charlie']
      .map(n => ({ n, el: screen.getByText(n) }))
      .sort((x, y) => (x.el.compareDocumentPosition(y.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))
      .map(x => x.n)
  }

  function reorderCalls() {
    return mockFetch.mock.calls.filter(c => c[0] === '/admin/custom-fields/reorder')
  }

  function fakeDataTransfer() {
    let stored = ''
    return {
      effectAllowed: '',
      dropEffect: '',
      setData: (_type: string, value: string) => { stored = value },
      getData: () => stored,
    }
  }

  // One act() per event, not one around the batch: the primitive's handlers
  // bail out when no reorder is in progress (so an ordinary drag falls through
  // to the browser), and batching dragstart with the dragover that follows it
  // would leave the row still rendering with dragFrom === null. A real browser
  // delivers these as separate tasks.
  async function drag(from: string, to: string | 'tail') {
    const dataTransfer = fakeDataTransfer()
    const target = to === 'tail' ? tail() : row(to)
    await act(async () => { fireEvent.dragStart(grip(from), { dataTransfer }) })
    await act(async () => { fireEvent.dragOver(target, { dataTransfer }) })
    await act(async () => { fireEvent.drop(target, { dataTransfer }) })
    await act(async () => { fireEvent.dragEnd(target, { dataTransfer }) })
  }

  it('drag Alpha, drop on Charlie inserts Alpha immediately before Charlie', async () => {
    await setup()
    await drag('Alpha', 'Charlie')
    expect(order()).toEqual(['Bravo', 'Alpha', 'Charlie'])
    expect(JSON.parse(String(reorderCalls()[0][1]!.body)).order).toEqual(['b', 'a', 'c'])
  })

  it('drag Charlie, drop on Alpha inserts Charlie immediately before Alpha', async () => {
    await setup()
    await drag('Charlie', 'Alpha')
    expect(order()).toEqual(['Charlie', 'Alpha', 'Bravo'])
    expect(JSON.parse(String(reorderCalls()[0][1]!.body)).order).toEqual(['c', 'a', 'b'])
  })

  it('drag Alpha, drop on the tail zone moves Alpha to the end', async () => {
    await setup()
    await drag('Alpha', 'tail')
    expect(order()).toEqual(['Bravo', 'Charlie', 'Alpha'])
    expect(JSON.parse(String(reorderCalls()[0][1]!.body)).order).toEqual(['b', 'c', 'a'])
  })

  it('drag Alpha, drop on Bravo changes nothing and persists nothing', async () => {
    await setup()
    await drag('Alpha', 'Bravo')
    expect(order()).toEqual(['Alpha', 'Bravo', 'Charlie'])
    expect(reorderCalls()).toHaveLength(0)
  })

  it('drag Charlie, drop on the tail zone changes nothing and persists nothing', async () => {
    await setup()
    await drag('Charlie', 'tail')
    expect(order()).toEqual(['Alpha', 'Bravo', 'Charlie'])
    expect(reorderCalls()).toHaveLength(0)
  })

  it('puts draggable on the grip, not on the whole row', async () => {
    await setup()
    // A whole-row draggable makes the browser's drag image the entire row —
    // the "whole row moving" feel the other two lists never had — and makes the
    // rendered grip purely decorative.
    expect(grip('Alpha')).toHaveAttribute('draggable', 'true')
    expect(row('Alpha')).not.toHaveAttribute('draggable', 'true')
  })

  it('dims the source row from state, without mutating style.opacity on the node', async () => {
    await setup()
    const dataTransfer = fakeDataTransfer()
    await act(async () => { fireEvent.dragStart(grip('Bravo'), { dataTransfer }) })
    expect(row('Bravo')).toHaveStyle({ opacity: '0.4' })
    expect(row('Alpha')).toHaveStyle({ opacity: '1' })
    await act(async () => { fireEvent.dragEnd(grip('Bravo'), { dataTransfer }) })
    expect(row('Bravo')).toHaveStyle({ opacity: '1' })
  })

  it('offers no grip while a row is being edited', async () => {
    await setup()
    await act(async () => { fireEvent.click(within(row('Bravo')).getByText('edit').closest('button')!) })
    const editInput = screen.getByDisplayValue('Bravo')
    expect(editInput).toBeInTheDocument()
    // Once editing starts, "Bravo" is an input value rather than text, so the
    // edited row has to be reached via the input rather than by name.
    const editingRow = editInput.closest('div')!.parentElement as HTMLElement
    expect(within(editingRow).queryByText('⠿')).not.toBeInTheDocument()
    // The other rows keep theirs.
    expect(grip('Alpha')).toHaveAttribute('draggable', 'true')
  })

  it('offers no drag at all on a demo-locked tenant', async () => {
    demo.demoLocked = true
    await setup()
    expect(grip('Alpha')).not.toHaveAttribute('draggable', 'true')
    await drag('Alpha', 'Charlie')
    expect(order()).toEqual(['Alpha', 'Bravo', 'Charlie'])
    expect(reorderCalls()).toHaveLength(0)
  })

  // Dragging is the only way to reorder this list with a pointer, and a
  // pointer is the only way to drag — so without these the list simply cannot
  // be reordered by anyone using a keyboard. The matrix mirrors the tag
  // table's and the saved views', because it is one shared implementation.
  describe('by keyboard', () => {
    // Scoped to the custom-fields list: the same page also renders the tag
    // table, which has a reorder live region of its own, and an unscoped
    // getByRole('status') would find whichever it liked.
    const status = () => within(row('Alpha').parentElement!.parentElement!).getByRole('status')

    async function press(name: string, key: 'ArrowUp' | 'ArrowDown') {
      const target = grip(name)
      target.focus()
      await act(async () => { fireEvent.keyDown(target, { key, altKey: true }) })
    }

    it('Alt+ArrowDown on the first field moves it down, announces it and persists', async () => {
      await setup()
      await press('Alpha', 'ArrowDown')
      expect(order()).toEqual(['Bravo', 'Alpha', 'Charlie'])
      expect(status()).toHaveTextContent('Alpha moved to position 2 of 3')
      expect(JSON.parse(String(reorderCalls()[0][1]!.body)).order).toEqual(['b', 'a', 'c'])
    })

    it('Alt+ArrowUp on the last field moves it to position 2', async () => {
      await setup()
      await press('Charlie', 'ArrowUp')
      expect(order()).toEqual(['Alpha', 'Charlie', 'Bravo'])
      expect(status()).toHaveTextContent('Charlie moved to position 2 of 3')
      expect(JSON.parse(String(reorderCalls()[0][1]!.body)).order).toEqual(['a', 'c', 'b'])
    })

    it('Alt+ArrowUp on the first field does nothing, announces nothing, persists nothing', async () => {
      await setup()
      await press('Alpha', 'ArrowUp')
      expect(order()).toEqual(['Alpha', 'Bravo', 'Charlie'])
      expect(status()).toHaveTextContent('')
      expect(reorderCalls()).toHaveLength(0)
    })

    it('Alt+ArrowDown on the last field does nothing, announces nothing, persists nothing', async () => {
      await setup()
      await press('Charlie', 'ArrowDown')
      expect(order()).toEqual(['Alpha', 'Bravo', 'Charlie'])
      expect(status()).toHaveTextContent('')
      expect(reorderCalls()).toHaveLength(0)
    })

    it('leaves focus on the field it moved, so a second press moves the same field', async () => {
      await setup()
      await press('Alpha', 'ArrowDown')
      expect(grip('Alpha')).toHaveFocus()
      await act(async () => { fireEvent.keyDown(grip('Alpha'), { key: 'ArrowDown', altKey: true }) })
      expect(order()).toEqual(['Bravo', 'Charlie', 'Alpha'])
    })

    it('makes the grip a Tab stop that names the field and the shortcut', async () => {
      await setup()
      // The only keyboard route into this list, so unlike the tag table's grip
      // it has to be reachable by Tab.
      expect(grip('Alpha')).toHaveAttribute('tabindex', '0')
      expect(grip('Alpha')).toHaveAccessibleName('Reorder Alpha. Press Alt with the up or down arrow keys.')
    })

    it('states the shortcut on screen for neither reorderable list', async () => {
      await setup()
      // Both visible hints were removed deliberately (operator: the lists read
      // as reorderable on their own). Asserted rather than merely absent so a
      // future edit cannot quietly reinstate one and re-diverge the two.
      expect(screen.queryByText(/Drag a handle to\s+reorder, or focus one\./))
        .not.toBeInTheDocument()
      expect(screen.queryByText(/Drag a handle to reorder, or focus a tag's name or description\./))
        .not.toBeInTheDocument()
    })

    it('still names the shortcut on the grip itself, which is what assistive tech reads', async () => {
      await setup()
      // dragReorder's grips carry it in their accessible name, so removing the
      // prose costs sighted users a visible cue but takes nothing from AT.
      expect(grip('Alpha')).toHaveAccessibleName(/Press Alt with the up or down arrow keys\./)
    })

    it('still exposes the tag shortcut to assistive tech after the visible copy went', async () => {
      await setup()
      // Removing the prose must not remove the only route for a screen-reader
      // user: TagTaxonomyTable keeps its own SR_ONLY sentence (wired via
      // aria-describedby) and the grip's accessible name carries it too.
      expect(screen.getByText(/To reorder this tag: .*Press Alt with the up or down arrow keys\./))
        .toBeInTheDocument()
    })

    it('is no keyboard target at all on a demo-locked tenant', async () => {
      demo.demoLocked = true
      await setup()
      expect(grip('Alpha')).not.toHaveAttribute('tabindex')
      expect(grip('Alpha')).not.toHaveAttribute('aria-label')
      await press('Alpha', 'ArrowDown')
      expect(order()).toEqual(['Alpha', 'Bravo', 'Charlie'])
      expect(reorderCalls()).toHaveLength(0)
    })

    it('is no keyboard target for a row being edited, which renders no grip', async () => {
      await setup()
      await act(async () => { fireEvent.click(within(row('Bravo')).getByText('edit').closest('button')!) })
      expect(screen.queryByLabelText(/^Reorder Bravo/)).toBeNull()
      expect(reorderCalls()).toHaveLength(0)
    })
  })
})

describe('Config — live keyword match summary', () => {
  function mockSummary(summary: { total: number; matched: number; newlyMatched: number; unmatched: number }) {
    mockFetch.mockImplementation(async (path: string) => {
      if (path === '/admin/config') return { ...BASE_CONFIG, keywords: ['election'] }
      if (path === '/admin/custom-fields') return []
      if (path === '/bills/drafts') return { drafts: [] }
      if (path === '/admin/keyword-match-summary') return summary
      throw new Error('unexpected path: ' + path)
    })
  }

  it('shows the count under the keywords box without a second line until the box is edited', async () => {
    mockSummary({ total: 60, matched: 22, newlyMatched: 3, unmatched: 0 })
    render(<Config />)

    expect(await screen.findByText('22 of 60 bills (37%)')).toBeInTheDocument()
    expect(screen.queryByText(/Saving these keywords/)).toBeNull()

    await replaceKeywords('election\nhealth care')
    expect(await screen.findByText(/Saving these keywords/)).toHaveTextContent('Saving these keywords would newly match 3 bills.')

    // The count follows the typing after the debounce, not on each keystroke.
    await waitFor(() => {
      const summaryCalls = mockFetch.mock.calls.filter(([p]) => p === '/admin/keyword-match-summary')
      expect(JSON.parse((summaryCalls[summaryCalls.length - 1][1] as RequestInit).body as string))
        .toEqual({ keywords: ['election', 'health care'] })
    })
  })
})

describe('Config — "Saved" flag timers', () => {
  it('leaves no timer running after the page unmounts within the flag window', async () => {
    const { unmount } = render(<Config />)
    const textarea = (await screen.findByLabelText('Bill summary')) as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: 'Focus only on bills affecting rural broadband access.' } })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      fireEvent.click(await screen.findByRole('button', { name: /save ai instructions/i }))
      await screen.findByText('Saved')
      unmount()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('Config — the keyword card collapses once keywords are saved', () => {
  function loadKeywords(keywords: string[], extra?: (path: string, init?: RequestInit) => unknown) {
    mockFetch.mockImplementation(async (path: string, init?: RequestInit) => {
      const handled = extra?.(path, init)
      if (handled !== undefined) return handled
      if (path === '/admin/config') return { ...BASE_CONFIG, keywords }
      if (path === '/admin/custom-fields') return []
      if (path === '/admin/keyword-match-summary') return { total: 60, matched: 22, newlyMatched: 0, unmatched: 0 }
      if (path === '/admin/keyword-resync-preview') return { wouldAdd: 0, wouldDemote: 0, wouldProtect: 0 }
      return {}
    })
  }
  const card = () => screen.getByRole('heading', { name: 'Bill keywords' }).parentElement as HTMLElement
  const chips = () => within(card()).queryAllByRole('listitem').map(li => li.textContent)

  it('shows the saved keywords as a short list with an Edit button, and no table', async () => {
    loadKeywords(['zoning', 'housing'])
    render(<Config />)
    const edit = await screen.findByRole('button', { name: 'Edit keywords' })
    expect(chips()).toEqual(['zoning', 'housing'])
    expect(screen.queryByLabelText('Keyword, row 1')).toBeNull()
    expect(within(card()).queryByRole('button', { name: /save keywords and sync/i })).toBeNull()
    expect(within(card()).queryByRole('button', { name: 'Clear' })).toBeNull()
    // The match count still shows while collapsed.
    expect(await screen.findByText('22 of 60 bills (37%)')).toBeInTheDocument()
  })

  it('names the keywords past the first twelve as a count', async () => {
    const many = Array.from({ length: 15 }, (_, i) => `term${i + 1}`)
    loadKeywords(many)
    render(<Config />)
    await screen.findByRole('button', { name: 'Edit keywords' })
    expect(chips()).toEqual(many.slice(0, 12))
    expect(within(card()).getByText('+3 more')).toBeInTheDocument()
    expect(within(card()).getByText(/15 keywords/)).toBeInTheDocument()
  })

  it('shows every keyword and no count when there are twelve or fewer', async () => {
    const twelve = Array.from({ length: 12 }, (_, i) => `term${i + 1}`)
    loadKeywords(twelve)
    render(<Config />)
    await screen.findByRole('button', { name: 'Edit keywords' })
    expect(chips()).toEqual(twelve)
    expect(within(card()).queryByText(/more$/)).toBeNull()
  })

  it('says "1 keyword" in the singular', async () => {
    loadKeywords(['zoning'])
    render(<Config />)
    await screen.findByRole('button', { name: 'Edit keywords' })
    expect(within(card()).getByText(/^1 keyword$/)).toBeInTheDocument()
  })

  it('starts open, with no Edit or Cancel, when no keywords are saved', async () => {
    loadKeywords([])
    render(<Config />)
    expect(await screen.findByLabelText('Keyword, row 1')).toBeInTheDocument()
    expect(screen.getByText(/No keywords configured/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Edit keywords' })).toBeNull()
    expect(within(card()).queryByRole('button', { name: 'Cancel' })).toBeNull()
  })

  it('opens the table on Edit with every row and the save button, focusing the first keyword', async () => {
    loadKeywords(['zoning', 'housing'])
    render(<Config />)
    fireEvent.click(await screen.findByRole('button', { name: 'Edit keywords' }))
    const first = await screen.findByLabelText('Keyword, row 1')
    expect(screen.getAllByLabelText(/^Keyword, row \d+$/).map(el => (el as HTMLInputElement).value)).toEqual(['zoning', 'housing', ''])
    await waitFor(() => expect(first).toHaveFocus())
    expect(within(card()).getByRole('button', { name: /save keywords and sync/i })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Edit keywords' })).toBeNull()
    expect(chips()).toEqual([])
  })

  it('folds the matching rules to two lines', async () => {
    loadKeywords(['zoning'])
    render(<Config />)
    await openKeywordEditor()
    const rules = within(card()).getByText(/Matching is case-insensitive/)
    const clamp = rules.closest('div') as HTMLElement
    expect(clamp.style.webkitLineClamp).toBe('2')
  })

  it('leaves focus alone after a save if the admin has moved to another field', async () => {
    let finishSave: (v: unknown) => void = () => {}
    loadKeywords(['zoning'], (path, init) => {
      if (path === '/admin/config' && init?.method === 'PUT') return new Promise(r => { finishSave = r })
      if (path === '/admin/keyword-resync') return { queued: 0, demoted: 0 }
      return undefined
    })
    render(<Config />)
    await replaceKeywords('election')
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true)
    try {
      fireEvent.click(screen.getByRole('button', { name: /save keywords and sync/i }))
      await waitFor(() => expect(mockFetch.mock.calls.some(([p, o]) => p === '/admin/config' && (o as RequestInit | undefined)?.method === 'PUT')).toBe(true))
      const other = screen.getByLabelText('Group name')
      other.focus()
      await act(async () => { finishSave({}) })
      await screen.findByRole('button', { name: 'Edit keywords' })
      expect(other).toHaveFocus()
    } finally {
      confirmSpy.mockRestore()
    }
  })

  it('caps the open table at a scrolling height', async () => {
    loadKeywords(['zoning', 'housing'])
    render(<Config />)
    await openKeywordEditor()
    const frame = within(card()).getByRole('group', { name: 'Keywords' }).querySelector('.tag-table') as HTMLElement
    expect(frame.style.overflowY).toBe('auto')
    expect(frame.style.maxHeight).not.toBe('')
  })

  it('Cancel drops unsaved edits, collapses, and returns focus to Edit', async () => {
    loadKeywords(['zoning', 'housing'])
    render(<Config />)
    await openKeywordEditor()
    fireEvent.click(screen.getByRole('button', { name: 'Delete row 2' }))
    fireEvent.click(within(card()).getByRole('button', { name: 'Cancel' }))
    const edit = await screen.findByRole('button', { name: 'Edit keywords' })
    expect(chips()).toEqual(['zoning', 'housing'])
    expect(edit).toHaveFocus()
    // Reopening shows the saved list, not the abandoned edit.
    fireEvent.click(edit)
    await screen.findByLabelText('Keyword, row 1')
    expect(screen.getAllByLabelText(/^Keyword, row \d+$/).map(el => (el as HTMLInputElement).value)).toEqual(['zoning', 'housing', ''])
  })

  it('Cancel also drops a pending Clear and its Undo', async () => {
    loadKeywords(['zoning'])
    render(<Config />)
    await openKeywordEditor()
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    fireEvent.click(within(card()).getByRole('button', { name: 'Cancel' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Edit keywords' }))
    await screen.findByLabelText('Keyword, row 1')
    expect(screen.getByRole('button', { name: 'Clear' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })

  it('collapses after a save and lists the saved keywords', async () => {
    loadKeywords(['zoning'], (path) => (path === '/admin/keyword-resync' ? { queued: 0, demoted: 0 } : undefined))
    render(<Config />)
    await replaceKeywords('election\nhealth care')
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true)
    try {
      fireEvent.click(screen.getByRole('button', { name: /save keywords and sync/i }))
      const edit = await screen.findByRole('button', { name: 'Edit keywords' })
      expect(chips()).toEqual(['election', 'health care'])
      expect(edit).toHaveFocus()
      // The "Saved" note stays visible after the card collapses.
      expect(within(card()).getByText('Saved')).toBeInTheDocument()
    } finally {
      confirmSpy.mockRestore()
    }
  })

  it('stays open when the save fails', async () => {
    loadKeywords(['zoning'], (path, init) => {
      if (path === '/admin/config' && init?.method === 'PUT') throw new Error('network')
      return undefined
    })
    render(<Config />)
    await replaceKeywords('election')
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true)
    try {
      fireEvent.click(screen.getByRole('button', { name: /save keywords and sync/i }))
      expect(await within(card()).findByText('Failed to save.')).toBeInTheDocument()
      expect(screen.getByLabelText('Keyword, row 1')).toHaveValue('election')
      expect(screen.queryByRole('button', { name: 'Edit keywords' })).toBeNull()
    } finally {
      confirmSpy.mockRestore()
    }
  })

  it('stays open after saving an empty list', async () => {
    loadKeywords(['zoning'], (path) => (path === '/admin/keyword-resync' ? { queued: 0, demoted: 0 } : undefined))
    render(<Config />)
    await openKeywordEditor()
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true)
    try {
      fireEvent.click(screen.getByRole('button', { name: /save keywords and sync/i }))
      await waitFor(() => expect(within(card()).getByText('Saved')).toBeInTheDocument())
      expect(screen.getByLabelText('Keyword, row 1')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Edit keywords' })).toBeNull()
      expect(within(card()).queryByRole('button', { name: 'Cancel' })).toBeNull()
    } finally {
      confirmSpy.mockRestore()
    }
  })

  it('offers "Show all keywords" in demo mode and opens a read-only table with no Cancel', async () => {
    loadKeywords(['zoning', 'housing'])
    demo.demoLocked = true
    try {
      render(<Config />)
      expect(await screen.findByRole('button', { name: 'Show all keywords' })).toBeEnabled()
      expect(screen.queryByRole('button', { name: 'Edit keywords' })).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Show all keywords' }))
      expect(await screen.findByLabelText('Keyword, row 1')).toHaveAttribute('readonly')
      expect(within(card()).getByRole('button', { name: 'Hide keywords' })).toBeInTheDocument()
      fireEvent.click(within(card()).getByRole('button', { name: 'Hide keywords' }))
      expect(await screen.findByRole('button', { name: 'Show all keywords' })).toBeInTheDocument()
    } finally {
      demo.demoLocked = false
    }
  })

  it('collapses again when the unsaved-changes guard discards the edits', async () => {
    // Discarding goes through the registration's reset(), which reverts to the
    // saved keywords. The card should not be left open on a list nobody is editing.
    loadKeywords(['zoning', 'housing'])
    const reg = renderInRegistry(<Config />)
    await openKeywordEditor()
    fireEvent.click(screen.getByRole('button', { name: 'Delete row 2' }))
    expect(reg.hasUnsaved()).toBe(true)
    act(() => { reg.resetAll() })
    expect(await screen.findByRole('button', { name: 'Edit keywords' })).toBeInTheDocument()
    expect(chips()).toEqual(['zoning', 'housing'])
  })
})
