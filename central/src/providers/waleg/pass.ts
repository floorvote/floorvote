import { sha256Hex, type ProviderContext } from '../sdk'
import {
  getWaAgenda, getWaBillDocuments, getWaIntroduced, getWaLegislation, getWaMeetings, getWaPrefiled, getWaStatusChanges,
} from './client'
import {
  toWaAgendaItem, toWaDocument, toWaLine, toWaMeeting, toWaRecords, toWaVersion, waDigits, waHearingMark, waNumber, waTextMark,
  type WaAgendaItem, type WaMeeting, type WaRecord,
} from './map'

/**
 * What a pass reads.
 *
 * The first pass of a UTC day asks for the whole biennium, which is one
 * request the service takes about a minute over. The others ask for what can
 * have changed: the last days' history lines, the biennium's texts, and the
 * hearings to come. Each measure those say something of gets a short mark, and
 * one whose mark moved since it was last read is asked for again.
 *
 * The marks are kept in the provider's cache with the number of the read that
 * last moved each. A pass's ETag is the day and that number, so a pass that
 * fails after its marks are kept loses nothing: the next still finds them
 * newer than the ETag core has.
 */
/** How many days of history lines a pass asks for, before today. An action is often entered a day or two late. */
const DAYS_BACK = 3
/** How far ahead a bill's hearings are looked for. Committees post their agendas about a week ahead. */
const DAYS_AHEAD = 21
/** More changed measures than this are read with the whole biennium. */
export const MOST_READ_ONE_BY_ONE = 120

interface Marks {
  day: string
  read: number
  /** The first characters of the mark's hash, and the read that last moved it. */
  of: Record<string, [string, number]>
}
const marksKey = (biennium: string) => `marks/${biennium}`

const dayAfter = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10) // ts-write-ok: a calendar day for a request, never stored

export interface WaPass { read: number; records: WaRecord[]; partial: boolean }

/** `etag` is the one core has, or null to read in full. Null when nothing has changed since it. */
export async function readWaPass(ctx: ProviderContext, biennium: string, etag: string | null): Promise<WaPass | null> {
  const [, day, number] = /^(\d{4}-\d{2}-\d{2})\/(\d+)$/.exec(etag ?? '') ?? []
  const kept = (await ctx.cache.list(marksKey(biennium))).get(marksKey(biennium))
  const before: Marks | null = kept ? JSON.parse(kept) : null
  const since = day === ctx.today && before?.day === ctx.today ? Number(number) : null

  const lines = new Map<string, string[]>()
  const texts = new Map<string, string[]>()
  const hearings = new Map<string, string[]>()
  const add = (to: Map<string, string[]>, number: string | null, mark: string) => { if (number) to.set(number, [...(to.get(number) ?? []), mark]) }
  for (const l of await getWaStatusChanges(biennium, dayAfter(ctx.today, -DAYS_BACK), dayAfter(ctx.today, 1), toWaLine)) add(lines, waNumber(l.billId), `${l.date} ${l.billId} ${l.line}`)
  for (const d of await getWaBillDocuments(biennium, toWaDocument)) add(texts, d.number, waTextMark(d))
  const meetings = await getWaMeetings(ctx.today, dayAfter(ctx.today, DAYS_AHEAD), toWaMeeting)
  for (const { meeting, agenda } of await readAgendas(ctx, meetings)) {
    for (const i of agenda) if (i.biennium === biennium) add(hearings, waNumber(i.billId), waHearingMark(meeting, i))
  }
  const joined = (of: Map<string, string[]>, number: string) => (of.get(number) ?? []).sort().join('\n')
  const hashed = async (s: string) => (s ? (await sha256Hex(s)).slice(0, 12) : '')

  const read = (before?.read ?? 0) + 1
  const marks: Marks = { day: ctx.today, read, of: {} }
  let moved = false
  // A measure that has lost its mark, as one whose only hearing was taken off an agenda has, moved too.
  for (const number of new Set([...lines.keys(), ...texts.keys(), ...hearings.keys(), ...Object.keys(before?.of ?? {})])) {
    const mark = await hashed([lines, texts, hearings].map(of => joined(of, number)).join('\n\n'))
    const was = before?.of[number]
    if (was?.[0] !== mark) moved = true
    marks.of[number] = was?.[0] === mark ? was : [mark, read]
  }
  if (moved || since === null) await ctx.cache.put({ [marksKey(biennium)]: JSON.stringify(marks) })
  const changed = since === null ? [] : Object.keys(marks.of).filter(n => marks.of[n][1] > since)
  if (since !== null && changed.length === 0) return null

  const extras = new Map<string, { texts: string; hearings: string }>()
  const extra = (number: string) => extras.get(number) ?? { texts: '', hearings: '' }
  for (const number of new Set([...texts.keys(), ...hearings.keys()])) extras.set(number, { texts: await hashed(joined(texts, number)), hearings: joined(hearings, number) })
  const latest = moved || since === null ? read : before!.read
  if (since !== null && changed.length <= MOST_READ_ONE_BY_ONE) {
    const versions = []
    // One request answers for both chambers' copies of an initiative.
    for (const digits of new Set(changed.map(waDigits))) versions.push(...(await getWaLegislation(biennium, digits, toWaVersion)).filter(v => changed.includes(v.number)))
    return { read: latest, records: toWaRecords(versions, extra), partial: true }
  }
  // Bills are filed from the December before a biennium begins.
  const introduced = await getWaIntroduced(biennium, `${Number(biennium.slice(0, 4)) - 1}-12-01`, toWaVersion)
  const prefiled = (await getWaPrefiled(toWaVersion)).filter(v => v.biennium === biennium)
  // One can be introduced between the two requests.
  const known = new Set(introduced.map(v => v.billId))
  return { read: latest, records: toWaRecords([...introduced, ...prefiled.filter(v => !known.has(v.billId))], extra), partial: false }
}

// Agendas.

/** Each meeting's agenda is a request of its own, so it is kept, by the month and id of the meeting. */
interface KeptAgenda { mark: string; day: string; agenda: WaAgendaItem[] }
const agendaPrefix = (m: Pick<WaMeeting, 'date'>) => `agenda/${m.date.slice(0, 7)}/`
/** Ends in a slash, so that no key is the start of another's. */
const agendaKey = (m: Pick<WaMeeting, 'date' | 'id'>) => `${agendaPrefix(m)}${m.id}/`
/** A meeting this near has its agenda read again each day even when the list says nothing of it changed. */
const NEAR_DAYS = 14
const KEEP_EVERY = 25

/**
 * Meetings with their agendas. One is asked for when the meeting is new or was
 * revised, and once a day while it is near, until the day after it. A
 * cancelled meeting's is left as it was.
 */
export async function readAgendas(ctx: ProviderContext, meetings: readonly WaMeeting[]): Promise<{ meeting: WaMeeting; agenda: WaAgendaItem[] }[]> {
  const kept = new Map<string, KeptAgenda>()
  for (const prefix of new Set(meetings.map(agendaPrefix))) for (const [key, value] of await ctx.cache.list(prefix)) kept.set(key, JSON.parse(value))
  let pending: Record<string, string> = {}
  const keep = async () => {
    if (Object.keys(pending).length > 0) await ctx.cache.put(pending)
    pending = {}
  }
  const [near, past] = [dayAfter(ctx.today, NEAR_DAYS), dayAfter(ctx.today, -1)]
  const out: { meeting: WaMeeting; agenda: WaAgendaItem[] }[] = []
  try {
    for (const m of meetings) {
      const key = agendaKey(m)
      const was = kept.get(key)
      const mark = [m.date, m.time, m.location, m.revised].join('|')
      const stale = !was || was.mark !== mark || (m.date >= past && m.date <= near && was.day !== ctx.today)
      if (!stale || m.cancelled) {
        out.push({ meeting: m, agenda: was?.agenda ?? [] })
        continue
      }
      const agenda = await getWaAgenda(m.id, toWaAgendaItem)
      pending[key] = JSON.stringify({ mark, day: ctx.today, agenda } satisfies KeptAgenda)
      out.push({ meeting: m, agenda })
      if (Object.keys(pending).length >= KEEP_EVERY) await keep()
    }
  } finally {
    await keep()
  }
  return out
}
