import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PROVIDERS } from '../../central/src/providers'
import type { Provider } from '../../central/src/providers'
import { PAGE_PATH, STAR_NOTE, STATES, TABLE_END, TABLE_START, renderProviderTable, withProviderTable } from './state-coverage'

const ROOT = resolve(__dirname, '../..')
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8')
const rowsOf = (page: string, name: string) => page.split('\n').filter(l => l.startsWith(`| ${name} |`) || l.startsWith(`| ${name}\\* |`))

describe('the provider table on the legislature data page', () => {
  it('matches what the providers declare (run `npm run gen:state-coverage`)', () => {
    const page = read(PAGE_PATH)
    expect(page).toBe(withProviderTable(page, PROVIDERS))
  })

  it('sits between its markers, once', () => {
    const page = read(PAGE_PATH)
    expect(page.split(TABLE_START)).toHaveLength(2)
    expect(page.split(TABLE_END)).toHaveLength(2)
    expect(page.indexOf(TABLE_START)).toBeLessThan(page.indexOf(TABLE_END))
  })

  it('lists LegiScan once, for every state, DC, and Congress, with its key', () => {
    const rows = rowsOf(read(PAGE_PATH), 'LegiScan')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toContain('[`legiscan`](https://github.com/floorvote/floorvote/tree/main/central/src/providers/legiscan)')
    expect(rows[0]).toContain('All 50 states, the District of Columbia, and Congress')
    expect(rows[0]).toContain('[`LEGISCAN_API_KEY`](https://')
  })

  it('lists each direct provider once, with its states, keys, and maintainers', () => {
    const page = read(PAGE_PATH)
    for (const p of PROVIDERS.filter(p => p.states)) {
      const rows = rowsOf(page, p.displayName)
      expect(rows, p.id).toHaveLength(1)
      expect(rows[0], `${p.id}: id`).toContain(`[\`${p.id}\`](https://github.com/floorvote/floorvote/tree/main/central/src/providers/${p.id})`)
      for (const code of p.states!) expect(rows[0], `${p.id}: ${code}`).toContain(`(${code})`)
      for (const h of p.coverage.maintainers) expect(rows[0], `${p.id}: ${h}`).toContain(`@${h}`)
      for (const k of p.coverage.keys ?? []) expect(rows[0], `${p.id}: ${k.name}`).toContain(`[\`${k.name}\`](${k.signUp})`)
    }
  })

  it('keeps the hand-written page around the table', () => {
    const page = read(PAGE_PATH)
    expect(page).toContain('# Using data directly from legislatures')
    expect(page).toContain("doesn't say which one your deployment uses")
  })
})

describe('renderProviderTable', () => {
  const base = PROVIDERS.find(p => p.id === 'mga')!
  const fake = (keys: Provider['coverage']['keys']) => ({ ...base, coverage: { maintainers: ['someone'], keys } }) as Provider

  it('says None for a provider with no keys', () => {
    expect(renderProviderTable([fake(undefined)])).toContain('| None |')
    expect(renderProviderTable([fake([])])).toContain('| None |')
  })

  it('links a required key with no "Optional"', () => {
    const t = renderProviderTable([fake([{ name: 'A_KEY', signUp: 'https://example.org/a' }])])
    expect(t).toContain('| [`A_KEY`](https://example.org/a) |')
    expect(t).not.toContain('Optional')
  })

  it('marks an optional key and says what it adds', () => {
    const t = renderProviderTable([fake([{ name: 'B_KEY', signUp: 'https://example.org/b', adds: 'bill text' }])])
    expect(t).toContain('Optional: [`B_KEY`](https://example.org/b) adds bill text')
  })

  it('puts several keys on separate lines of one cell', () => {
    const t = renderProviderTable([fake([
      { name: 'A_KEY', signUp: 'https://example.org/a' },
      { name: 'B_KEY', signUp: 'https://example.org/b', adds: 'votes' },
    ])])
    expect(t).toContain('[`A_KEY`](https://example.org/a)<br>Optional: [`B_KEY`]')
  })

  it('stars a provider that fetches full data only for tracked bills, and explains the star under the table', () => {
    const starred = renderProviderTable([{ ...base, ingestAll: undefined } as Provider])
    expect(starred).toContain(`| ${base.displayName}\\* |`)
    expect(starred).toContain('\n\n\\* For bills no team tracks, this provider keeps only the status and latest action.')
    const plain = renderProviderTable([{ ...base, ingestAll: { perPass: 5 } } as Provider])
    expect(plain).toContain(`| ${base.displayName} |`)
    expect(plain).not.toContain('\\*')
    expect(plain).not.toContain('Bills no team tracks')
  })

  it('says how often a provider syncs, from its declared hours', () => {
    const hourly = Array.from({ length: 24 }, (_, h) => h)
    expect(renderProviderTable([{ ...base, fullHoursEt: hourly, listChangeHashes: undefined } as Provider])).toContain('| Every hour |')
    expect(renderProviderTable([{ ...base, fullHoursEt: undefined, listChangeHashes: undefined } as Provider])).toContain('| 3 times a day |')
    const legiscan = PROVIDERS.find(p => p.id === 'legiscan')!
    expect(renderProviderTable([legiscan])).toContain('| 3 times a day, and 7 lighter checks of tracked bills |')
  })

  it('lists LegiScan before the direct providers', () => {
    const lines = renderProviderTable(PROVIDERS).split('\n')
    expect(lines[2]).toMatch(/^\| LegiScan\\\* \|/)
  })
})

describe('withProviderTable', () => {
  it('replaces only what lies between the markers', () => {
    const page = `before\n${TABLE_START}\nstale\n${TABLE_END}\nafter\n`
    const out = withProviderTable(page, PROVIDERS)
    expect(out.startsWith(`before\n${TABLE_START}\n| Provider |`)).toBe(true)
    expect(out.endsWith(`|\n\n${STAR_NOTE}\n${TABLE_END}\nafter\n`)).toBe(true)
    expect(out).not.toContain('stale')
  })

  it('is stable when run twice', () => {
    const once = withProviderTable(`${TABLE_START}\n${TABLE_END}\n`, PROVIDERS)
    expect(withProviderTable(once, PROVIDERS)).toBe(once)
  })

  it('throws when the markers are missing or out of order', () => {
    expect(() => withProviderTable('no markers', PROVIDERS)).toThrow(/markers/)
    expect(() => withProviderTable(`${TABLE_END}\n${TABLE_START}`, PROVIDERS)).toThrow(/markers/)
  })
})

describe('provider declarations', () => {
  it('give each provider a maintainer, as a bare GitHub handle', () => {
    for (const p of PROVIDERS) {
      expect(p.coverage.maintainers.length, p.id).toBeGreaterThan(0)
      for (const h of p.coverage.maintainers) expect(h, p.id).toMatch(/^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/)
    }
  })

  it('only name states the page knows', () => {
    for (const p of PROVIDERS) for (const s of p.states ?? []) expect(STATES, `${p.id}: ${s}`).toHaveProperty(s)
  })

  it('declare only keys the provider reads, each with an https sign-up page', () => {
    for (const p of PROVIDERS) {
      for (const k of p.coverage.keys ?? []) {
        expect(p.envKeys as readonly string[], `${p.id}: ${k.name}`).toContain(k.name)
        expect(k.signUp, `${p.id}: ${k.name}`).toMatch(/^https:\/\//)
      }
    }
  })

  it('declare every *_API_KEY the provider reads', () => {
    for (const p of PROVIDERS) {
      const declared = (p.coverage.keys ?? []).map(k => k.name)
      for (const e of p.envKeys as readonly string[]) if (e.endsWith('_API_KEY')) expect(declared, `${p.id}: ${e}`).toContain(e)
    }
  })

  it('mark a key optional exactly when the provider runs without it', () => {
    for (const p of PROVIDERS) {
      for (const k of p.coverage.keys ?? []) {
        if (!p.configured) continue // LegiScan reports no configured check; its key is required by central itself
        const without = p.configured({} as never)
        expect(!!k.adds, `${p.id}: ${k.name}`).toBe(without)
      }
    }
  })
})
