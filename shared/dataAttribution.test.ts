import { describe, it, expect } from 'vitest'
import { GOVINFO_ATTRIBUTION, LEGISCAN_ATTRIBUTION, orderCredits, type ProviderCredit } from './dataAttribution'

const congress: ProviderCredit = { id: 'govinfo', ...GOVINFO_ATTRIBUTION }
const legiscan: ProviderCredit = { id: 'legiscan', ...LEGISCAN_ATTRIBUTION }
const dc: ProviderCredit = { id: 'lims', name: 'DC Council LIMS', url: 'https://lims.dccouncil.gov' }
const md: ProviderCredit = { id: 'mga', name: 'Maryland General Assembly', url: 'https://mgaleg.maryland.gov' }
const va: ProviderCredit = { id: 'lis', name: 'Virginia Legislative Information System', url: 'https://lis.virginia.gov' }
const names = (credits: ProviderCredit[]) => credits.map(c => c.name)

describe('the order of an instance\'s data credits', () => {
  it('puts Congress.gov first, then LegiScan, then state providers by name', () => {
    expect(names(orderCredits([va, legiscan, md, congress, dc]))).toEqual([
      'Congress.gov', 'LegiScan', 'DC Council LIMS', 'Maryland General Assembly', 'Virginia Legislative Information System',
    ])
  })

  it('puts Congress.gov ahead of LegiScan alone', () => {
    expect(names(orderCredits([legiscan, congress]))).toEqual(['Congress.gov', 'LegiScan'])
  })

  it('puts LegiScan ahead of state providers when there is no Congress credit', () => {
    expect(names(orderCredits([md, legiscan, dc]))).toEqual(['LegiScan', 'DC Council LIMS', 'Maryland General Assembly'])
  })

  it('sorts state providers by the name a reader sees, not by id', () => {
    // By id this would be lims, lis, mga: DC, Virginia, Maryland.
    expect(names(orderCredits([va, md, dc]))).toEqual(['DC Council LIMS', 'Maryland General Assembly', 'Virginia Legislative Information System'])
  })

  it('leaves the list it was given as it was', () => {
    const given = [md, legiscan, congress]
    orderCredits(given)
    expect(given).toEqual([md, legiscan, congress])
  })

  it('keeps an empty list empty, and one credit as it is', () => {
    expect(orderCredits([])).toEqual([])
    expect(orderCredits([dc])).toEqual([dc])
  })
})

describe('LegiScan\'s license note', () => {
  it('speaks of LegiScan\'s own data, not of where an instance\'s data comes from', () => {
    expect(LEGISCAN_ATTRIBUTION.note).toBe(
      'LegiScan publishes its data under the Creative Commons Attribution 4.0 license, which lets anyone reuse it with credit.',
    )
  })
})
