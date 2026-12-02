import { describe, it, expect } from 'vitest'
import { PROVIDERS } from '../../src/providers'
import { vocabularyLabels } from '../../src/lib/vocabulary'
import { example } from './example'

// FloorVote doesn't write text that explains legislative procedure (what a bill
// type, a status, a stage, or an event type means): a procedure expert could
// find it wrong. A vocabulary term has a label and nothing else to say. An
// extra's hover may only say where its data comes from, and every one that
// does is listed here, so a new one fails this test until someone decides it
// is provenance and adds it on purpose.
const PROVENANCE_EXTRA_HOVERS: Record<string, string> = {
  'govinfo.summary': 'The latest summary written by the Congressional Research Service of the Library of Congress. It describes the bill\'s most significant provisions, and the label says which version of the bill it covers.',
  'govinfo.policyArea': 'The one broad subject the Congressional Research Service files the measure under.',
  'govinfo.costEstimate': 'The Congressional Budget Office\'s estimate of what the measure would cost.',
  'lis.summaryPassed': 'The summary of the bill as both chambers passed it, before the Governor\'s amendments.',
  'lis.summaryPassedSenate': 'The summary of the bill as the Senate passed it.',
  'lis.summaryPassedHouse': 'The summary of the bill as the House of Delegates passed it.',
  'lis.summaryIntroduced': 'The Division of Legislative Services\' summary of the bill as it was introduced. The bill\'s description is its latest summary.',
}

const providers = [...PROVIDERS, example]

describe.each(providers.map(p => [p.id, p] as const))('%s vocabulary', (_id, provider) => {
  const v = provider.vocabulary

  it('gives no status a description of what it means', () => {
    for (const s of Object.values(v.statuses)) expect('explainer' in s, s.label).toBe(false)
  })

  it('gives no bill type a description of what it means', () => {
    for (const [value, t] of Object.entries(v.billTypes)) expect('explainer' in t, value).toBe(false)
  })

  it('gives no event type a description of what it means', () => {
    for (const [id, t] of Object.entries(v.eventTypes)) expect('explainer' in t, id).toBe(false)
  })

  it('serves no explainer on /bills/labels for a status, bill type, or event type', () => {
    const labels = vocabularyLabels(provider)
    for (const s of labels.statuses) expect(Object.keys(s).sort(), s.label).toEqual(['label', 'rank', 'stage'])
    for (const t of labels.billTypes) expect(Object.keys(t).sort(), t.value).toEqual(['label', 'value'])
    for (const t of labels.eventTypes) expect(Object.keys(t).sort(), String(t.typeId)).toEqual(['kind', 'label', 'typeId'])
  })
})

describe('extra hovers', () => {
  const hovers = Object.fromEntries(
    PROVIDERS.flatMap(p => Object.entries(p.vocabulary.extras ?? {})
      .filter(([, e]) => e.explainer !== undefined)
      .map(([key, e]) => [`${p.id}.${key}`, e.explainer] as const)),
  )

  it('says only where the data comes from, in a hover that is on the provenance list', () => {
    expect(hovers).toEqual(PROVENANCE_EXTRA_HOVERS)
  })
})
