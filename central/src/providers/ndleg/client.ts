import { rateLimitedFetch } from '../sdk'

/**
 * Client for the North Dakota Legislative Assembly's API, which is a set of
 * static JSON files and needs no key: https://ndlegis.gov/legislative-api-documentation
 *
 * An assembly is two years, "69-2025", and has one file of every bill and one
 * of every roll call, 8 MB and 11 MB at the end of the 69th. The files are
 * rewritten when something in them changes, and each answer says when that was.
 */
export const NDLEG_SITE = 'https://ndlegis.gov'
const API = `${NDLEG_SITE}/api`

/** Requests a second. The Legislature names no limit, so this is a gentle one. */
const RATE = 1

export interface NdSessionRow { id: string; name: string; type: string; start: string }
export interface NdAssemblyRow { assembly: number; assembly_name: string; assembly_year: string; biennium_start: number; biennium_end: number; sessions: NdSessionRow[] }
export interface NdMemberRow { id: number; name: string; salutation: string; chamber: string; party: string; district: string; url: string }
export interface NdRollCallRef { id?: string }
export interface NdActionRow { id: number; description: string; date: string; category: string; chamber: string | null; bill_version: string | null; roll_call: NdRollCallRef }
export interface NdBillRow {
  name: string
  number: string
  summary: string | null
  title: string
  chamber: string | null
  session_id: string
  url: string
  video_url: string
  testimony_url: string
  current_status: string
  agency: string | null
  sponsors: { id: number; name: string; type: string; chamber: string | null; primary: boolean }[]
  actions: NdActionRow[]
  versions: { lc_number: string; description: string; document_url: string }[]
  hearings: { id: number; description: string; type: string; date: string; committee: { id: number; name: string } | null; room: string | null }[]
}
export interface NdRollCallRow {
  id: string
  bill: string | null
  chamber: string
  date: string
  description: string
  division: string | null
  passed: boolean
  total_yeas: number
  total_nays: number
  total_absent: number
  member_votes: { member_id: number; name: string; vote: string }[]
}

/** The files the provider reads for an assembly, by the key each keeps its rows under. */
export interface NdFiles { bills: NdBillRow; roll_call: NdRollCallRow; members: NdMemberRow }
/** What each row must have to be one of these, so a page or another file in its place isn't read as an empty one. */
const NEEDS: Readonly<Record<keyof NdFiles, readonly string[]>> = {
  bills: ['name', 'title', 'session_id', 'sponsors', 'actions', 'versions', 'hearings'],
  roll_call: ['id', 'chamber', 'date', 'description', 'passed', 'member_votes'],
  members: ['id', 'name', 'chamber', 'party', 'district', 'url'],
}

const options = { ratePerSec: RATE, bucketKey: 'ndleg', retryTransient: true }
const fileUrl = (assembly: string, file: keyof NdFiles) => `${API}/assembly/${assembly}/data/${file}.json`

async function getJson(url: string): Promise<Record<string, unknown>> {
  const res = await rateLimitedFetch(url, {}, options)
  if (!res.ok) throw new Error(`North Dakota HTTP ${res.status} for ${url}`)
  let body: unknown
  try {
    body = await res.json()
  } catch {
    throw new Error(`North Dakota gave something other than JSON for ${url}`)
  }
  if (typeof body !== 'object' || body === null) throw new Error(`North Dakota gave something other than a file for ${url}`)
  return body as Record<string, unknown>
}

/** Every assembly the API has, newest first. */
export async function getNdAssemblies(): Promise<NdAssemblyRow[]> {
  const rows = Object.values(await getJson(`${API}/data/assemblies.json`)) as NdAssemblyRow[]
  if (rows.length === 0 || rows.some(a => !a?.assembly_year || !Array.isArray(a.sessions))) throw new Error('North Dakota\'s list of assemblies can\'t be read')
  return rows.sort((a, b) => b.biennium_start - a.biennium_start)
}

/** An assembly's rows of one kind. Fails closed: an error, a page, a file of another assembly or kind, or a row that lacks a field throws. */
export async function getNdFile<K extends keyof NdFiles>(assembly: string, file: K): Promise<NdFiles[K][]> {
  const url = fileUrl(assembly, file)
  const body = await getJson(url)
  const rows = body[file]
  // Rows come as a list, or keyed by number.
  if (`${body.assembly}` !== assembly.split('-')[0] || typeof rows !== 'object' || rows === null) throw new Error(`North Dakota's ${file} for ${assembly} is another file`)
  return (Object.values(rows) as Record<string, unknown>[]).map(row => {
    const missing = NEEDS[file].filter(f => row[f] === undefined)
    if (missing.length > 0) throw new Error(`North Dakota's ${file} has a row with no ${missing.join(', ')}`)
    return row as unknown as NdFiles[K]
  })
}

/** When an assembly's files last changed, as one string. Null when an answer doesn't say. */
export async function ndFilesChanged(assembly: string): Promise<string | null> {
  const when: string[] = []
  for (const file of Object.keys(NEEDS) as (keyof NdFiles)[]) {
    const url = fileUrl(assembly, file)
    const res = await rateLimitedFetch(url, { method: 'HEAD' }, options)
    if (!res.ok) throw new Error(`North Dakota HTTP ${res.status} for ${url}`)
    const at = Date.parse(res.headers.get('last-modified') ?? '')
    if (Number.isNaN(at)) return null
    when.push(String(at / 1000))
  }
  return when.join(' ')
}
