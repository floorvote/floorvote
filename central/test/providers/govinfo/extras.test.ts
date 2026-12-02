import { describe, it, expect } from 'vitest'
import { readBillDetail, detailKeys, resolveDetail, type DetailIds } from '../../../src/providers/govinfo/detail'
import { parseBillFile } from '../../../src/providers/govinfo/map'
import { vocabulary } from '../../../src/providers/govinfo/vocabulary'
import { fixtureFiles } from '../../helpers/govinfoZip'

// Real Bill Status files recorded from https://www.govinfo.gov/bulkdata/BILLSTATUS/119/

async function detailOf(name: string, edit: (xml: string) => string = x => x) {
  const m = /^BILLSTATUS-(\d+)([a-z]+)(\d+)\.xml$/.exec(name)!
  const xml = edit(fixtureFiles.get(name)!)
  const { record } = await parseBillFile(name, xml, { congress: Number(m[1]), type: m[2].toUpperCase() as 'HR' }, null)
  return readBillDetail(name, xml, record)
}

/** Every key gets the next number, as central's id table would hand them out. */
function idsFor(detail: ReturnType<typeof readBillDetail>): DetailIds {
  const keys = detailKeys(detail)
  let next = 1000
  const table = (list: string[]) => new Map(list.map(k => [k, next++]))
  return {
    person: table(keys.person), doc: table(keys.doc), committee: table(keys.committee), subject: table(keys.subject), bill: table(keys.bill),
  }
}

const estimate = (pubDate: string, title: string, url: string, description: string) =>
  `<item><pubDate>${pubDate}</pubDate><title>${title}</title><url>${url}</url><description>${description}</description></item>`

const withEstimates = (items: string[]) => (xml: string) =>
  xml.replace(/<cboCostEstimates>[\s\S]*?<\/cboCostEstimates>/, `<cboCostEstimates>${items.join('')}</cboCostEstimates>`)

describe('where GovInfo\'s extras go', () => {
  it('places the public law number and the policy area in the metadata line, and the CRS summary in the box', () => {
    const placements = Object.fromEntries(Object.entries(vocabulary.extras ?? {}).map(([k, e]) => [k, e.placement ?? 'panel']))
    expect(placements).toEqual({ summary: 'panel', publicLaw: 'meta', policyArea: 'meta' })
  })

  it('no longer sends the cost estimate as an extra', async () => {
    const detail = await detailOf('BILLSTATUS-119hr3132.xml')
    expect(Object.keys(detail.extras)).not.toContain('costEstimate')
    expect(Object.keys(vocabulary.extras ?? {})).not.toContain('costEstimate')
  })

  it('still reads the policy area and the public law number', async () => {
    const law = await detailOf('BILLSTATUS-119hr766.xml')
    expect(law.extras.publicLaw).toBe('119-120')
    const area = await detailOf('BILLSTATUS-119hr3132.xml')
    expect(area.extras.policyArea).toBe('Armed Forces and National Security')
  })
})

describe('GovInfo\'s CBO cost estimates as supplements', () => {
  it('lists a bill\'s one estimate as a supplement that links to cbo.gov and downloads nothing', async () => {
    const detail = await detailOf('BILLSTATUS-119hr3132.xml')
    const { supplements } = await resolveDetail(detail, idsFor(detail))
    expect(supplements).toHaveLength(1)
    expect(supplements[0]).toMatchObject({
      date: '2025-06-20', type: 'Cost Estimate',
      title: 'H.R. 3132, Certified Help Options in Claims Expertise for Veterans Act of 2025',
      description: 'As ordered reported by the House Committee on Veterans’ Affairs on May 6, 2025',
      state_link: 'https://www.cbo.gov/publication/61479',
      url: '', supplement_size: 0, supplement_hash: '',
    })
  })

  it('lists every estimate on the bill, not only the newest, each with its own id', async () => {
    const detail = await detailOf('BILLSTATUS-119hr3132.xml', withEstimates([
      estimate('2025-06-20T21:30:00Z', 'Estimate one', 'https://www.cbo.gov/publication/1', 'As ordered reported'),
      estimate('2025-09-02T10:00:00Z', 'Estimate two', 'https://www.cbo.gov/publication/2', 'As passed'),
      estimate('2025-07-01T10:00:00Z', 'Estimate three', 'https://www.cbo.gov/publication/3', 'As amended'),
    ]))
    const { supplements } = await resolveDetail(detail, idsFor(detail))
    expect(supplements.map(s => s.state_link).sort()).toEqual([
      'https://www.cbo.gov/publication/1', 'https://www.cbo.gov/publication/2', 'https://www.cbo.gov/publication/3',
    ])
    expect(new Set(supplements.map(s => s.supplement_id)).size).toBe(3)
  })

  it('keeps an estimate\'s id between runs and never gives it a text document\'s id', async () => {
    const edit = withEstimates([estimate('2025-06-20T21:30:00Z', 'One', 'https://www.cbo.gov/publication/1', 'x')])
    const a = await detailOf('BILLSTATUS-119hr3132.xml', edit)
    const b = await detailOf('BILLSTATUS-119hr3132.xml', edit)
    expect(detailKeys(a).doc).toEqual(detailKeys(b).doc)
    const keys = detailKeys(a).doc
    expect(new Set(keys).size).toBe(keys.length)
    const first = await resolveDetail(a, idsFor(a))
    expect(first.supplements[0].supplement_id).not.toBe(first.texts[0]?.doc_id)
  })

  it('has no supplements when the bill has no estimates, and skips one with no web address', async () => {
    const none = await detailOf('BILLSTATUS-119hr3132.xml', xml => xml.replace(/<cboCostEstimates>[\s\S]*?<\/cboCostEstimates>/, ''))
    expect((await resolveDetail(none, idsFor(none))).supplements).toEqual([])
    const noUrl = await detailOf('BILLSTATUS-119hr3132.xml', withEstimates([
      estimate('2025-06-20T21:30:00Z', 'No link', '', 'x'),
      estimate('2025-06-21T21:30:00Z', 'Linked', 'https://www.cbo.gov/publication/9', 'y'),
    ]))
    const { supplements } = await resolveDetail(noUrl, idsFor(noUrl))
    expect(supplements.map(s => s.title)).toEqual(['Linked'])
  })

  it('lists the same estimate once when the file repeats it', async () => {
    const dup = estimate('2025-06-20T21:30:00Z', 'Same', 'https://www.cbo.gov/publication/5', 'x')
    const detail = await detailOf('BILLSTATUS-119hr3132.xml', withEstimates([dup, dup]))
    expect((await resolveDetail(detail, idsFor(detail))).supplements).toHaveLength(1)
  })

  it('lists estimates oldest first and dates them to the day', async () => {
    const detail = await detailOf('BILLSTATUS-119hr3132.xml', withEstimates([
      estimate('2025-09-02T10:00:00Z', 'Late', 'https://www.cbo.gov/publication/2', 'x'),
      estimate('2025-06-20T21:30:00Z', 'Early', 'https://www.cbo.gov/publication/1', 'x'),
    ]))
    const { supplements } = await resolveDetail(detail, idsFor(detail))
    expect(supplements.map(s => [s.date, s.title])).toEqual([['2025-06-20', 'Early'], ['2025-09-02', 'Late']])
  })
})
