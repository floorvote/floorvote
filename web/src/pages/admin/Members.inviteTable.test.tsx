import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { Members } from './Members'
import * as api from '../../lib/api'

const OWNER = {
  id: 'owner-1', email: 'owner@example.com', name: 'Sole Owner', role: 'owner' as const, title: null,
  createdAt: '2024-01-01T00:00:00Z', lastActive: '2024-01-01T00:00:00Z', deactivatedAt: null, roles: [],
  canVote: true, voteCount: 0, loginTrouble: false, emailBounce: null, hasLoggedIn: true, invitedBy: null,
}

vi.mock('../../hooks/useAuth', () => ({
  useAuth: () => ({
    user: { id: 'owner-1', email: 'owner@example.com', name: 'Sole Owner', role: 'owner' },
    loading: false,
  }),
}))
const demoState = vi.hoisted(() => ({ demoLocked: false }))
vi.mock('../../context/DemoContext', () => ({
  useDemo: () => ({ demoMode: false, demoLocked: demoState.demoLocked }),
}))

let invitePosts: unknown[] = []

beforeEach(() => {
  invitePosts = []
  vi.spyOn(api, 'apiFetch').mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === '/admin/members') return [OWNER] as never
    if (path === '/admin/roles') return [] as never
    if (path === '/admin/members/bulk-invite') {
      invitePosts.push(JSON.parse(String(init?.body)))
      return { summary: { invited: 1, exists: 0, duplicate: 0, invalid: 0 }, results: [] } as never
    }
    return {} as never
  })
})
afterEach(() => { vi.restoreAllMocks(); demoState.demoLocked = false })

async function renderMembers() {
  render(<MemoryRouter><Members /></MemoryRouter>)
  await screen.findByText('Sole Owner')
}

const paste = (label: string, text: string) =>
  fireEvent.paste(screen.getByLabelText(label), { clipboardData: { getData: () => text } })

const OUTLOOK = 'Jane Doe <jane@example.org>; "Ortiz, Sam" <sam@example.org>'

describe('invite table blank row', () => {
  it('prompts for a person instead of showing example data that reads as a real invitee', async () => {
    await renderMembers()
    expect(screen.getByLabelText('Invitee name, row 1')).toHaveAttribute('placeholder', 'Add a person…')
    expect(screen.getByLabelText('Invitee title, row 1')).not.toHaveAttribute('placeholder')
    expect(screen.getByLabelText('Invitee email, row 1')).not.toHaveAttribute('placeholder')
  })
})

describe('Members invite table', () => {
  it('fills a row per person, names and emails, from a pasted Outlook To line', async () => {
    await renderMembers()
    paste('Invitee name, row 1', OUTLOOK)
    expect(screen.getByLabelText('Invitee name, row 1')).toHaveValue('Jane Doe')
    expect(screen.getByLabelText('Invitee email, row 1')).toHaveValue('jane@example.org')
    expect(screen.getByLabelText('Invitee name, row 2')).toHaveValue('Ortiz, Sam')
    expect(screen.getByLabelText('Invitee email, row 2')).toHaveValue('sam@example.org')
  })

  it('leaves an ordinary single-address paste to the browser', async () => {
    await renderMembers()
    paste('Invitee email, row 1', 'jane@example.org')
    expect(screen.getByLabelText('Invitee email, row 1')).toHaveValue('')
  })

  it('shows an invalid email on its row and leaves the row out of the button count', async () => {
    await renderMembers()
    paste('Invitee name, row 1', 'Jane Doe <jane@example.org>; Bad Bob <bob@example.org>')
    await userEvent.clear(screen.getByLabelText('Invitee email, row 2'))
    await userEvent.type(screen.getByLabelText('Invitee email, row 2'), 'bob@nowhere')
    expect(screen.getByLabelText('Invitee name, row 2')).toHaveAccessibleDescription(/Not a valid email/)
    expect(screen.getByRole('button', { name: 'Send 1 invite' })).toBeInTheDocument()
  })

  it('shows a row with no email as a problem and leaves it out of the count', async () => {
    await renderMembers()
    await userEvent.type(screen.getByLabelText('Invitee name, row 1'), 'Just A Name')
    expect(screen.getByLabelText('Invitee name, row 1')).toHaveAccessibleDescription(/Needs an email/)
    expect(screen.getByRole('button', { name: 'Send invites' })).toBeDisabled()
  })

  it('flags both rows that share an email', async () => {
    await renderMembers()
    paste('Invitee name, row 1', 'Jane Doe <jane@example.org>; J Doe <JANE@example.org>; Sam <sam@example.org>')
    expect(screen.getByLabelText('Invitee name, row 1')).toHaveAccessibleDescription(/Duplicate email/)
    expect(screen.getByLabelText('Invitee name, row 2')).toHaveAccessibleDescription(/Duplicate email/)
    expect(screen.getByLabelText('Invitee name, row 3')).not.toHaveAccessibleDescription(/Duplicate/)
    expect(screen.getByRole('button', { name: 'Send 1 invite' })).toBeInTheDocument()
  })

  it('sends each valid row\'s name, title, and email with the chosen role', async () => {
    await renderMembers()
    await userEvent.type(screen.getByLabelText('Invitee name, row 1'), 'Jane Doe')
    await userEvent.type(screen.getByLabelText('Invitee title, row 1'), 'Director')
    await userEvent.type(screen.getByLabelText('Invitee email, row 1'), 'jane@example.org')
    await userEvent.type(screen.getByLabelText('Invitee email, row 2'), 'bad')
    await userEvent.selectOptions(screen.getByLabelText('Role'), 'admin')
    await userEvent.click(screen.getByRole('button', { name: 'Send 1 invite' }))
    await waitFor(() => expect(invitePosts).toHaveLength(1))
    expect(invitePosts[0]).toEqual({
      role: 'admin',
      invitees: [{ name: 'Jane Doe', title: 'Director', email: 'jane@example.org' }],
    })
    expect(await screen.findByText('1 invited')).toBeInTheDocument()
  })

  it('saves a CSV with Name, Title, and Email headers on "Download CSV template"', async () => {
    let saved: Blob | undefined
    let fileName = ''
    URL.createObjectURL = vi.fn((b: Blob) => { saved = b; return 'blob:x' })
    URL.revokeObjectURL = vi.fn()
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { fileName = this.download })
    await renderMembers()
    await userEvent.click(screen.getByRole('button', { name: 'Download CSV template' }))
    expect(click).toHaveBeenCalled()
    expect(fileName).toMatch(/\.csv$/)
    const text = await new Promise<string>(resolve => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result).replace(/^\uFEFF/, ''))
      reader.readAsText(saved!)
    })
    const lines = text.trim().split('\n')
    expect(lines[0]).toBe('Name,Title,Email')
    expect(lines).toHaveLength(3)
  })

  it('fills the table from a chosen CSV file, titles included, matching headers in any case', async () => {
    await renderMembers()
    const file = new File(['email,NAME,Title\njane@example.org,Jane Doe,Director\nsam@example.org,Sam Ortiz,Analyst\n'], 'team.csv', { type: 'text/csv' })
    await userEvent.upload(screen.getByLabelText('Choose a CSV file of invitees'), file)
    await waitFor(() => expect(screen.getByLabelText('Invitee name, row 1')).toHaveValue('Jane Doe'))
    expect(screen.getByLabelText('Invitee title, row 1')).toHaveValue('Director')
    expect(screen.getByLabelText('Invitee email, row 1')).toHaveValue('jane@example.org')
    expect(screen.getByLabelText('Invitee title, row 2')).toHaveValue('Analyst')
    expect(screen.getByRole('button', { name: 'Send 2 invites' })).toBeInTheDocument()
  })

  it('opens the file picker from "Upload completed CSV…"', async () => {
    await renderMembers()
    const input = screen.getByLabelText('Choose a CSV file of invitees') as HTMLInputElement
    const open = vi.spyOn(input, 'click')
    await userEvent.click(screen.getByRole('button', { name: 'Upload completed CSV…' }))
    expect(open).toHaveBeenCalled()
  })

  it('sorts from the Name header and does not offer drag reorder', async () => {
    await renderMembers()
    paste('Invitee name, row 1', 'Zed <z@example.org>; Amy <a@example.org>')
    expect(document.querySelector('.tag-table')).toHaveAttribute('data-reorderable', 'false')
    await userEvent.click(within(document.querySelector('.tag-table') as HTMLElement).getByRole('button', { name: /^Name/ }))
    expect(screen.getByLabelText('Invitee name, row 1')).toHaveValue('Amy')
  })

  it('is locked in demo mode: read-only table, and the buttons are disabled', async () => {
    demoState.demoLocked = true
    await renderMembers()
    expect(within(document.querySelector('.tag-table') as HTMLElement).queryAllByRole('textbox')).toHaveLength(0)
    expect(screen.getByRole('button', { name: 'Send invites' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Download CSV template' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Upload completed CSV…' })).toBeDisabled()
  })

  it('puts the position classes on all three columns and no grip, which the narrow-screen collapse keys on', async () => {
    await renderMembers()
    const table = document.querySelector('.tag-table') as HTMLElement
    expect(table).toHaveAttribute('data-reorderable', 'false')
    expect(table.querySelectorAll('.tag-table-reorder')).toHaveLength(0)
    // Header plus the one blank row.
    expect(table.querySelectorAll('.tag-table-first')).toHaveLength(2)
    expect(table.querySelectorAll('.tag-table-mid')).toHaveLength(2)
    expect(table.querySelectorAll('.tag-table-last')).toHaveLength(2)
  })

  it('keeps the rows that were not sent after a successful send, and clears the ones that were', async () => {
    await renderMembers()
    paste('Invitee name, row 1', 'Jane Doe <jane@example.org>; Sam <sam@example.org>; J Again <JANE@example.org>')
    await userEvent.type(screen.getByLabelText('Invitee name, row 4'), 'No Email')
    await userEvent.click(screen.getByRole('button', { name: 'Send 1 invite' }))
    expect(await screen.findByText('1 invited')).toBeInTheDocument()
    // Jane and J Again share an email, so only Sam was valid and sent.
    expect(invitePosts[0]).toMatchObject({ invitees: [{ email: 'sam@example.org' }] })
    expect(screen.getByLabelText('Invitee name, row 1')).toHaveValue('Jane Doe')
    expect(screen.getByLabelText('Invitee name, row 2')).toHaveValue('J Again')
    expect(screen.getByLabelText('Invitee name, row 3')).toHaveValue('No Email')
    expect(screen.queryByDisplayValue('Sam')).not.toBeInTheDocument()
  })
})
