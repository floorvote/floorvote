import { describe, it, expect } from 'vitest'
import { renderSampleEmail, ALL_SAMPLE_EMAIL_TYPES, SAMPLE_ASSOC_NAME } from '../../src/lib/sampleEmails'
import { color } from '../../../shared/tokens'

// One guardrail for ALL email types. Every type in the SampleEmailType registry
// is rendered here and checked against the shared shell contract + snapshotted.
// Adding a new email type (registry case in sampleEmails.ts) auto-enrolls it —
// so a new type physically cannot ship without passing these invariants and
// getting a reviewable snapshot. This is what keeps the emails from drifting.

const APP = 'https://sample.test'

describe('email conformance — every sample type shares the shell contract', () => {
  for (const type of ALL_SAMPLE_EMAIL_TYPES) {
    describe(type, () => {
      const { subject, html } = renderSampleEmail(type, APP)

      it('is a full HTML doc on the 560px gray shell', () => {
        expect(html).toContain('<!DOCTYPE html>')
        expect(html).toContain('width="560"')
        expect(html).toContain(color.surfaceSubtle) // #f8fafc gray backdrop
      })

      it('carries the FloorVote wordmark and the instance name', () => {
        expect(html).toContain('/email-icons/wordmark.png') // wordmark lockup image
        expect(html).toContain('alt="FloorVote"') // product name for a11y / images-off
        expect(html).toContain(SAMPLE_ASSOC_NAME)
      })

      it('has a bordered footer and a non-empty subject', () => {
        expect(html).toContain('border-top:1px solid')
        expect(subject.length).toBeGreaterThan(0)
      })

      it('uses the blue CTA button (navy reserved for chips) with no arrow glyph in CTA buttons (the "Full summary on FloorVote →" text link is the exception)', () => {
        expect(html).toContain(`background:${color.accentBlue}`) // #3b82f6, not navy
        // The abridged summary's "Full summary on FloorVote →" is a text link, not a button.
        expect(html.replaceAll('Full summary on FloorVote →</a>', '')).not.toContain('→</a>')
      })

      // The web app's colors are CSS variables that follow the color mode; email
      // clients don't support them, and emails stay light. They get the literals.
      it('uses literal colors, never CSS variables', () => {
        expect(html).not.toContain('var(')
        expect(subject).not.toContain('var(')
      })

      it('matches its committed snapshot', () => {
        expect(html).toMatchSnapshot()
      })
    })
  }
})

describe('email date ranges are consistently spaced (en-dash with spaces)', () => {
  it('week-ahead range uses " – "', () => {
    const { html } = renderSampleEmail('week-ahead', APP)
    expect(html).toContain('June 15 – June 19')
  })
  it('digest range uses " – "', () => {
    const { html } = renderSampleEmail('digest', APP)
    expect(html).toMatch(/\w+ \d+ – \w+ \d+/)
  })
})

// The short-notice hearing alert (#1074): one meeting on two bills and one date-only hearing.
describe('the hearing alert sample', () => {
  it('is registered, with the several-hearings subject, both bills, and a date-only entry', () => {
    expect(ALL_SAMPLE_EMAIL_TYPES).toContain('hearing-alert')
    const { subject, html } = renderSampleEmail('hearing-alert' as never, APP)
    expect(subject).toBe('[Sample] 4 hearing updates on your prioritized bills')
    expect(html).toContain('SB 204')
    expect(html).toContain('HB 517')
    expect(html).toMatch(/Thursday, June 18<\/div>/)
  })

  it('shows a cancelled entry and a moved entry, the moved one with its old time struck through', () => {
    const { html } = renderSampleEmail('hearing-alert' as never, APP)
    expect(html).toContain('Cancelled: HB 301 hearing, Wednesday 2 p.m.')
    expect(html).toContain('Moved: SB 118 hearing, now Wednesday 2 p.m.')
    expect(html).toMatch(/line-through[^>]*>[^<]*(<[^>]*>)*[^<]*Tuesday, June 16, 9 a\.m\./)
  })
})
