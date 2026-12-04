import { describe, it, expect } from 'vitest'
import { federalSiteName, sourceSiteLabel } from './BillTextPanel'

describe('sourceSiteLabel', () => {
  it('names Congress.gov and GovInfo for a federal text', () => {
    expect(sourceSiteLabel('https://www.congress.gov/bill/119th-congress/house-bill/284/text')).toBe('View on Congress.gov')
    expect(sourceSiteLabel('https://www.govinfo.gov/content/pkg/BILLS-119hr284ih/html/BILLS-119hr284ih.htm')).toBe('View on GovInfo')
  })
  it('keeps the general words for a state site, a lookalike host, and a link that is not a URL', () => {
    expect(sourceSiteLabel('https://legislature.mi.gov/documents/x.htm')).toBe('View on legislature')
    expect(sourceSiteLabel('https://notcongress.gov.example.com/x')).toBe('View on legislature')
    expect(sourceSiteLabel('not a url')).toBe('View on legislature')
  })
  it('names the federal site alone for the not-cached links, and nothing for a state site', () => {
    expect(federalSiteName('https://www.congress.gov/119/bills/hr284/BILLS-119hr284ih.pdf')).toBe('Congress.gov')
    expect(federalSiteName('https://www.govinfo.gov/x.pdf')).toBe('GovInfo')
    expect(federalSiteName('https://www.ilga.gov/x.pdf')).toBeNull()
  })
})
