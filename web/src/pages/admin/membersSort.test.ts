import { describe, it, expect } from 'vitest'
import { sortMembers, type SortableMember } from './membersSort'

function m(id: string, over: Partial<SortableMember> = {}): SortableMember {
  return {
    id, email: `${id}@example.com`, name: id, role: 'member',
    lastActive: '2024-01-01 00:00:00', hasLoggedIn: true, deactivatedAt: null,
    invitedBy: null, canVote: true, emailBounce: null, ...over,
  }
}
const ids = (xs: SortableMember[]) => xs.map(x => x.id)

describe('sortMembers', () => {
  it('sorts Name A to Z on the first click', () => {
    expect(ids(sortMembers([m('Cy'), m('Al'), m('Bo')], 'name', 'asc', null))).toEqual(['Al', 'Bo', 'Cy'])
  })
  it('sorts Role owner, admin, member, ties by name', () => {
    const list = [m('Zed', { role: 'member' }), m('Al', { role: 'member' }), m('Bo', { role: 'admin' }), m('Cy', { role: 'owner' })]
    expect(ids(sortMembers(list, 'role', 'asc', null))).toEqual(['Cy', 'Bo', 'Al', 'Zed'])
  })
  it('sorts Invited by A to Z with no inviter last, ties by name', () => {
    const inv = (name: string) => ({ id: name, name, email: `${name}@example.com` })
    const list = [m('A', { invitedBy: null }), m('B', { invitedBy: inv('Zoe') }), m('C', { invitedBy: inv('Amy') }), m('D', { invitedBy: inv('Amy') })]
    expect(ids(sortMembers(list, 'invitedBy', 'asc', null))).toEqual(['C', 'D', 'B', 'A'])
  })
  it('sorts Last active newest first', () => {
    const list = [m('Old', { lastActive: '2024-01-01 00:00:00' }), m('New', { lastActive: '2025-01-01 00:00:00' }), m('Mid', { lastActive: '2024-06-01 00:00:00' })]
    expect(ids(sortMembers(list, 'lastActive', 'asc', null))).toEqual(['New', 'Mid', 'Old'])
  })
  it('puts people who never signed in last under Last active, in both directions', () => {
    const list = [m('Never', { hasLoggedIn: false, lastActive: '2030-01-01 00:00:00' }), m('Old', { lastActive: '2024-01-01 00:00:00' }), m('New', { lastActive: '2025-01-01 00:00:00' })]
    expect(ids(sortMembers(list, 'lastActive', 'asc', null))).toEqual(['New', 'Old', 'Never'])
    expect(ids(sortMembers(list, 'lastActive', 'desc', null))).toEqual(['Old', 'New', 'Never'])
  })
  it('sorts Status Active, Invite pending, Email bounced, Deactivated', () => {
    const inviter = { id: 'x', name: 'X', email: 'x@example.com' }
    const list = [
      m('D', { deactivatedAt: '2024-02-01 00:00:00' }),
      m('B', { invitedBy: inviter, hasLoggedIn: false, emailBounce: { reason: null } }),
      m('P', { invitedBy: inviter, hasLoggedIn: false }),
      m('A'),
    ]
    expect(ids(sortMembers(list, 'status', 'asc', null))).toEqual(['A', 'P', 'B', 'D'])
  })
  it('sorts Can vote yes first, ties by name', () => {
    const list = [m('B', { canVote: false }), m('Z', { canVote: true }), m('A', { canVote: true })]
    expect(ids(sortMembers(list, 'canVote', 'asc', null))).toEqual(['A', 'Z', 'B'])
  })
  it('reverses a column but keeps ties by name A to Z', () => {
    const list = [m('B', { canVote: false }), m('Z', { canVote: true }), m('A', { canVote: true }), m('C', { canVote: false })]
    expect(ids(sortMembers(list, 'canVote', 'desc', null))).toEqual(['B', 'C', 'A', 'Z'])
  })
  it('does not mutate its input', () => {
    const list = [m('B'), m('A')]
    sortMembers(list, 'name', 'asc', null)
    expect(ids(list)).toEqual(['B', 'A'])
  })
  it('pins the signed-in person on top only for the default sort', () => {
    const list = [m('Al', { role: 'owner' }), m('Zed', { role: 'member' })]
    expect(ids(sortMembers(list, 'role', 'asc', 'Zed'))).toEqual(['Zed', 'Al'])
    expect(ids(sortMembers(list, 'role', 'desc', 'Al'))).toEqual(['Zed', 'Al'])
    expect(ids(sortMembers(list, 'name', 'asc', 'Zed'))).toEqual(['Al', 'Zed'])
    expect(ids(sortMembers(list, 'role', 'asc', null))).toEqual(['Al', 'Zed'])
  })
})
