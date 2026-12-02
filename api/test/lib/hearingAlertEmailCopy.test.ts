import { describe, it, expect } from 'vitest'
import { renderHearingAlertEmail, type AlertHearing } from '../../src/lib/hearingAlertEmail'

// The short-notice hearing alert calls the bills "prioritized bills" in its subject and its heading line, the same
// term the Notifications page and the email digest use.

const hearing = (over: Partial<AlertHearing> = {}): AlertHearing => ({
  date: '2026-06-10', time: '09:00:00', location: null, description: null, zone: 'America/New_York',
  bills: [{ id: 'b1', billNumber: 'HB 1', state: 'XX', href: 'https://x.test/XX/2026/HB 1' }],
  ...over,
})

const heading = (hearings: AlertHearing[]) => renderHearingAlertEmail({ hearings, assocName: 'Team', appUrl: 'https://x.test' })

describe('the hearing alert email calls them prioritized bills', () => {
  it('for one hearing set', () => {
    expect(heading([hearing()])).toContain('A hearing on a prioritized bill was just scheduled')
  })
  it('for several hearings set', () => {
    expect(heading([hearing(), hearing()])).toContain('2 hearings on prioritized bills were just scheduled')
  })
  it('for one hearing cancelled and several cancelled', () => {
    expect(heading([hearing({ cancelled: true })])).toContain('A hearing on a prioritized bill was just cancelled')
    expect(heading([hearing({ cancelled: true }), hearing({ cancelled: true })])).toContain('2 hearings on prioritized bills were just cancelled')
  })
  it('for one hearing moved and several moved', () => {
    const moved = { movedFrom: { date: '2026-06-09', time: null } }
    expect(heading([hearing(moved)])).toContain('A hearing on a prioritized bill was just moved')
    expect(heading([hearing(moved), hearing(moved)])).toContain('2 hearings on prioritized bills were just moved')
  })
  it('for a mix of changes', () => {
    expect(heading([hearing(), hearing({ cancelled: true })])).toContain('2 updates on hearings of prioritized bills')
  })
  it('never says "priority bill" in any of them', () => {
    const all = [heading([hearing()]), heading([hearing({ cancelled: true }), hearing()])].join('')
    expect(all).not.toMatch(/priority bill/)
  })
})
