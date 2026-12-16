import { describe, it, expect } from 'vitest'
import { buildBioUpdates } from './build-people-bio-statements'

describe('buildBioUpdates', () => {
  it('writes one UPDATE per person with an integer people_id and an escaped bio', () => {
    const { statements, skipped } = buildBioUpdates([
      { people_id: 101, bio: { born: "O'Neil" } },
      { people_id: '202', bio: null },
    ])
    expect(skipped).toBe(0)
    expect(statements).toEqual([
      `UPDATE people SET bio_json = '{"born":"O''Neil"}' WHERE people_id = 101;`,
      `UPDATE people SET bio_json = 'null' WHERE people_id = 202;`,
    ])
  })

  it('skips a people_id that is not a plain integer, and nothing it holds reaches a statement', () => {
    const evil = '1; DROP TABLE tenants; --'
    const { statements, skipped } = buildBioUpdates([
      { people_id: evil, bio: {} },
      { people_id: '1 OR 1=1', bio: {} },
      { people_id: '12abc', bio: {} },
      { people_id: '1e3', bio: {} },
      { people_id: ' 7 ', bio: {} },
      { people_id: 1.5, bio: {} },
      { people_id: -3, bio: {} },
      { people_id: 0, bio: {} },
      { people_id: '', bio: {} },
      { people_id: null, bio: {} },
      { people_id: undefined, bio: {} },
      { people_id: [5], bio: {} },
      { people_id: { toString: () => '9; DROP TABLE people' }, bio: {} },
      { people_id: Number.MAX_SAFE_INTEGER + 2, bio: {} },
      { people_id: 303, bio: {} },
    ])
    expect(skipped).toBe(14)
    expect(statements).toEqual([`UPDATE people SET bio_json = '{}' WHERE people_id = 303;`])
    expect(statements.join('\n')).not.toMatch(/DROP|OR 1=1/)
  })
})
