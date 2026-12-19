import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { Profile } from './Profile'
import * as api from '../lib/api'

const hoisted = vi.hoisted(() => ({ name: '' as string, title: null as string | null }))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: {
      id: 'u1', email: 'a@b.c', name: hoisted.name, role: 'member', title: hoisted.title,
      canVote: true, emailDigestEnabled: true, emailWeekAheadEnabled: true, lastSeenFeed: null,
      isLastOwner: false,
    },
    loading: false, authError: false,
    setTitle: () => {}, setName: () => {}, setEmailDigestEnabled: () => {}, setLastSeenFeed: () => {},
  }),
}))
vi.mock('../context/ConfigContext', () => ({
  useConfig: () => ({ config: { orgNoun: 'coalition' }, multiState: false, loading: false }),
}))
vi.mock('../context/DemoContext', () => ({
  useDemo: () => ({ demoMode: false, demoLocked: false }),
}))

function renderAt(state?: { focusField: 'name' | 'title' }) {
  vi.spyOn(api, 'apiFetch').mockImplementation(async () => ({}) as never)
  return render(
    <MemoryRouter initialEntries={[{ pathname: '/account', state }]}>
      <Profile />
    </MemoryRouter>,
  )
}

beforeEach(() => { vi.restoreAllMocks(); hoisted.name = ''; hoisted.title = null })

describe('Profile name and title', () => {
  it('says where the name appears, under the Name field', () => {
    renderAt()
    expect(screen.getByText(/name appears in comments, @mentions, reactions, and the Members list/i)).toBeInTheDocument()
  })

  it('says where the title appears, under the Title field', () => {
    renderAt()
    expect(screen.getByText(/title appears beside your name in comments and the Members list/i)).toBeInTheDocument()
  })

  it('focuses the name field when asked to', () => {
    renderAt({ focusField: 'name' })
    expect(screen.getByLabelText('Name')).toHaveFocus()
  })

  it('focuses the title field when asked to', () => {
    hoisted.name = 'Ada'
    renderAt({ focusField: 'title' })
    expect(screen.getByLabelText('Title')).toHaveFocus()
  })

  it('focuses nothing when opened any other way', () => {
    renderAt()
    expect(screen.getByLabelText('Name')).not.toHaveFocus()
    expect(screen.getByLabelText('Title')).not.toHaveFocus()
  })
})
