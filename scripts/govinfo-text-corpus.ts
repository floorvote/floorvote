/**
 * Runs central's GovInfo text renderer (central/src/providers/govinfo/render.ts, #1101) over the text versions a
 * Congress lists in GovInfo's Bill Status bulk data, and reports how many render and pass the text-preservation
 * check, which elements the files hold, and every version that would fall back to the PDF, with the reason.
 *
 *   npx tsx scripts/govinfo-text-corpus.ts [--congress 119] [--cache DIR] [--sample N | --all] [--out FILE]
 *                                          [--rate 4] [--types hr,s,...]
 *   npx tsx scripts/govinfo-text-corpus.ts --render in.xml out.html     (render one file; regenerates a test fixture)
 *
 * Read-only: it downloads the eight Bill Status zips (public domain, no key) and each version's XML, and writes only
 * under --cache and --out. Downloads are cached, so a run can stop and resume, and are paced (--rate requests a
 * second, default 4) as a courtesy: GovInfo documents no limit for its bulk data.
 *
 * --sample N draws a stratified sample of about N versions: every bill type and every stage (the package name's
 * suffix: ih, rh, eh, enr, es, eas, ...) appears, a stratum of 25 or fewer is taken whole, and the rest is split among
 * the larger strata in proportion, with a fixed seed so a rerun asks for the same files. --all takes every version.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { unzipSync } from 'fflate'
import { parseXml } from '../central/src/providers/govinfo/xml'
import { unregisteredMarks } from '../shared/renderMarks'
import { BillXmlError, checkTextPreserved, renderBillXml, type RenderReport } from '../central/src/providers/govinfo/render'

const BASE = 'https://www.govinfo.gov'
const TYPES = ['hr', 's', 'hres', 'sres', 'hjres', 'sjres', 'hconres', 'sconres']
const UA = 'floorvote-corpus-check (https://github.com/floorvote/floorvote)'

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`)
  return i === -1 ? fallback : process.argv[i + 1]
}
const flag = (name: string) => process.argv.includes(`--${name}`)

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))

// ---- Pacing: one request every 1/rate seconds, however many are in flight.
let nextSlot = 0
async function pace(ratePerSec: number): Promise<void> {
  const gap = 1000 / ratePerSec
  const now = Date.now()
  const at = Math.max(now, nextSlot)
  nextSlot = at + gap
  if (at > now) await sleep(at - now)
}

async function get(url: string, ratePerSec: number): Promise<{ status: number; bytes: Uint8Array }> {
  for (let attempt = 1; ; attempt++) {
    await pace(ratePerSec)
    try {
      const res = await fetch(url, { headers: { 'user-agent': UA }, redirect: 'manual' })
      if ([429, 502, 503, 504].includes(res.status) && attempt < 4) {
        await res.arrayBuffer().catch(() => {})
        await sleep(2000 * attempt)
        continue
      }
      return { status: res.status, bytes: new Uint8Array(await res.arrayBuffer()) }
    } catch (err) {
      if (attempt >= 4) throw err
      await sleep(2000 * attempt)
    }
  }
}

// ---- The list of versions

interface Version { pkg: string; type: string; stage: string }

/** The stage of a package: `BILLS-119hr72ih` is `ih`, `BILLS-119sres502ats` is `ats`. */
function stageOf(pkg: string, type: string, congress: number): string {
  const m = new RegExp(`^(?:BILLS|PLAW)-${congress}${type}\\d+([a-z]*)$`).exec(pkg)
  return m ? (m[1] || 'none') : 'other'
}

async function listVersions(congress: number, types: string[], cache: string, rate: number): Promise<Version[]> {
  const out = new Map<string, Version>()
  for (const type of types) {
    const zipPath = join(cache, `BILLSTATUS-${congress}-${type}.zip`)
    if (!existsSync(zipPath)) {
      const res = await get(`${BASE}/bulkdata/BILLSTATUS/${congress}/${type}/BILLSTATUS-${congress}-${type}.zip`, rate)
      if (res.status !== 200) { console.error(`${type}: the zip answered ${res.status}; skipped`); continue }
      writeFileSync(zipPath, res.bytes)
    }
    const files = unzipSync(readFileSync(zipPath))
    let n = 0
    for (const [name, bytes] of Object.entries(files)) {
      if (!name.endsWith('.xml')) continue
      const root = parseXml(new TextDecoder().decode(bytes)).root
      const bill = root.children.find(c => c.name === 'bill')
      const versions = bill?.children.find(c => c.name === 'textVersions')
      for (const v of versions?.children ?? []) {
        for (const f of v.children.find(c => c.name === 'formats')?.children ?? []) {
          const url = f.children.find(c => c.name === 'url')?.text.trim() ?? ''
          const m = /\/content\/pkg\/((?:BILLS|PLAW)-[A-Za-z0-9]+)\//.exec(url)
          if (m && !out.has(m[1])) { out.set(m[1], { pkg: m[1], type, stage: stageOf(m[1], type, congress) }); n++ }
        }
      }
    }
    console.error(`${type}: ${n} text versions`)
  }
  return [...out.values()].sort((a, b) => (a.pkg < b.pkg ? -1 : 1))
}

/** A small seeded generator, so a rerun samples the same files. */
function rng(seed: number): () => number {
  let s = seed >>> 0
  return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}

function stratified(all: Version[], target: number): Version[] {
  const strata = new Map<string, Version[]>()
  for (const v of all) {
    const k = `${v.type}/${v.stage}`
    strata.set(k, [...(strata.get(k) ?? []), v])
  }
  const small = [...strata.values()].filter(s => s.length <= 25)
  const large = [...strata.values()].filter(s => s.length > 25)
  const taken = small.flat()
  const budget = Math.max(0, target - taken.length)
  const largeTotal = large.reduce((n, s) => n + s.length, 0)
  const rand = rng(1101)
  for (const s of large) {
    const want = Math.max(25, Math.round(budget * s.length / largeTotal))
    const pool = [...s]
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]] }
    taken.push(...pool.slice(0, Math.min(want, pool.length)))
  }
  return taken.sort((a, b) => (a.pkg < b.pkg ? -1 : 1))
}

// ---- Checking one version

interface Result {
  pkg: string; type: string; stage: string
  outcome: 'ok' | 'no-xml' | 'fallback'
  reason?: string
  xmlBytes?: number; htmlBytes?: number; ms?: number
  unknown?: string[]
  elements?: Record<string, number>
}

async function check(v: Version, cache: string, rate: number): Promise<Result> {
  const base = { pkg: v.pkg, type: v.type, stage: v.stage }
  const file = join(cache, 'xml', `${v.pkg}.xml`)
  let xml: string
  if (existsSync(file)) {
    xml = readFileSync(file, 'utf8')
  } else {
    const res = await get(`${BASE}/content/pkg/${v.pkg}/xml/${v.pkg}.xml`, rate)
    if (res.status !== 200) return { ...base, outcome: 'no-xml', reason: `HTTP ${res.status}` }
    try { xml = new TextDecoder('utf-8', { fatal: true }).decode(res.bytes) } catch { return { ...base, outcome: 'fallback', reason: 'the XML is not UTF-8' } }
    writeFileSync(file, xml)
  }
  const report: RenderReport = { elements: {}, unknown: [] }
  const t0 = performance.now()
  try {
    const html = renderBillXml(xml, report)
    const problem = checkTextPreserved(xml, html)
    const ms = Math.round(performance.now() - t0)
    if (problem) return { ...base, outcome: 'fallback', reason: problem, xmlBytes: xml.length, ms, unknown: report.unknown, elements: report.elements }
    const stray = unregisteredMarks(html)
    if (stray.length > 0) return { ...base, outcome: 'fallback', reason: `marks the renderer adds that shared/renderMarks.ts doesn't list: ${stray.slice(0, 3).join(' ')}`, xmlBytes: xml.length }
    if (/<script|\son[a-z]+=|javascript:/i.test(html)) return { ...base, outcome: 'fallback', reason: 'the page holds script-like markup', xmlBytes: xml.length }
    return { ...base, outcome: 'ok', xmlBytes: xml.length, htmlBytes: html.length, ms, unknown: report.unknown, elements: report.elements }
  } catch (err) {
    if (err instanceof BillXmlError) return { ...base, outcome: 'fallback', reason: err.message, xmlBytes: xml.length }
    throw err
  }
}

async function main() {
  if (flag('render')) {
    const [, , , input, output] = process.argv
    writeFileSync(output, renderBillXml(readFileSync(input, 'utf8')))
    return
  }
  const congress = Number(arg('congress', '119'))
  const rate = Number(arg('rate', '4'))
  const cache = arg('cache') ?? join(process.cwd(), `govinfo-text-cache-${congress}`)
  const out = arg('out') ?? join(cache, 'results.json')
  const types = (arg('types') ?? TYPES.join(',')).split(',')
  mkdirSync(join(cache, 'xml'), { recursive: true })

  const all = await listVersions(congress, types, cache, rate)
  const chosen = flag('all') ? all : stratified(all, Number(arg('sample', '2000')))
  console.error(`${all.length} text versions listed; checking ${chosen.length}${flag('all') ? '' : ' (stratified sample)'}`)

  const results: Result[] = []
  const prior = existsSync(out) ? (JSON.parse(readFileSync(out, 'utf8')) as Result[]) : []
  const done = new Map(prior.map(r => [r.pkg, r]))
  let i = 0
  const workers = Array.from({ length: Math.min(4, Math.ceil(rate)) }, async () => {
    while (i < chosen.length) {
      const v = chosen[i++]
      const r = done.get(v.pkg) ?? await check(v, cache, rate)
      results.push(r)
      if (results.length % 100 === 0) {
        console.error(`${results.length}/${chosen.length}`)
        writeFileSync(out, JSON.stringify(results))
      }
    }
  })
  await Promise.all(workers)
  results.sort((a, b) => (a.pkg < b.pkg ? -1 : 1))
  writeFileSync(out, JSON.stringify(results))
  console.log(summary(all, results))
}

function summary(all: Version[], results: Result[]): string {
  const lines: string[] = []
  const ok = results.filter(r => r.outcome === 'ok')
  const noXml = results.filter(r => r.outcome === 'no-xml')
  const bad = results.filter(r => r.outcome === 'fallback')
  const withXml = results.length - noXml.length
  lines.push(`listed ${all.length}; checked ${results.length}; with XML ${withXml}; rendered and passed ${ok.length}; no XML ${noXml.length}; failed ${bad.length}`)
  lines.push(`pass rate: ${(100 * ok.length / Math.max(1, withXml)).toFixed(2)}% of versions with XML, ${(100 * ok.length / Math.max(1, results.length)).toFixed(2)}% of all checked`)
  lines.push('\nby type and stage (checked / with XML / passed):')
  const strata = new Map<string, Result[]>()
  for (const r of results) strata.set(`${r.type}/${r.stage}`, [...(strata.get(`${r.type}/${r.stage}`) ?? []), r])
  for (const [k, rs] of [...strata].sort()) lines.push(`  ${k}: ${rs.length} / ${rs.filter(r => r.outcome !== 'no-xml').length} / ${rs.filter(r => r.outcome === 'ok').length}`)
  const elements: Record<string, number> = {}
  const unknown = new Map<string, number>()
  for (const r of ok.concat(bad)) {
    for (const [k, n] of Object.entries(r.elements ?? {})) elements[k] = (elements[k] ?? 0) + n
    for (const u of r.unknown ?? []) unknown.set(u, (unknown.get(u) ?? 0) + 1)
  }
  lines.push('\nunknown elements (versions that held each):')
  for (const [k, n] of [...unknown].sort((a, b) => b[1] - a[1])) lines.push(`  ${k}: ${n}`)
  lines.push('\nelement counts:')
  for (const [k, n] of Object.entries(elements).sort((a, b) => b[1] - a[1])) lines.push(`  ${k}: ${n}`)
  lines.push('\nno XML:')
  for (const r of noXml) lines.push(`  ${r.pkg}: ${r.reason}`)
  lines.push('\nfallbacks (rendered or parsed, but not stored):')
  for (const r of bad) lines.push(`  ${r.pkg}: ${r.reason}`)
  const big = ok.concat(bad).filter(r => r.xmlBytes).sort((a, b) => b.xmlBytes! - a.xmlBytes!).slice(0, 5)
  lines.push('\nlargest XML: ' + big.map(r => `${r.pkg} ${(r.xmlBytes! / 1e6).toFixed(2)}MB${r.ms === undefined ? ' (not rendered)' : ` ${r.ms}ms`}`).join('; '))
  lines.push(`digest: ${createHash('sha256').update(results.map(r => r.pkg + r.outcome).join()).digest('hex').slice(0, 12)}`)
  return lines.join('\n')
}

main().catch(err => { console.error(err); process.exit(1) })
