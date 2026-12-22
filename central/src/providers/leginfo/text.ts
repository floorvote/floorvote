import { readVersionXml, type CaFile } from './client'
import { versionOfUrl } from './map'
import { BillXmlError, checkTextPreserved, renderCaml } from './render'
import type { ProviderContext, RemoteZipEntry } from '../sdk'

/**
 * Bill text. The bulk file holds each version's XML, and the Legislature's
 * website can't be read by a program (client.ts), so the text is read out of
 * the file and rendered (render.ts).
 *
 * Each pass keeps where every version's XML sits in the file it read. A
 * file keeps its name and contents for about a week, so an ingest hours later
 * reads the same one, with one request.
 */
type Place = [offset: number, compressedSize: number, size: number]
interface Piece { file: string; etag: string; at: Record<string, Place> }
type Cache = Pick<ProviderContext, 'cache'>

export interface IndexedVersion { id: string; number: number; entry: RemoteZipEntry }

/** Versions are kept in this many pieces, by bill number, so reading one never loads them all. */
const PIECES = 64
const pieceKey = (tag: string, number: number) => `text/${tag}/${number % PIECES}/`

/** The zip entry a version row names. */
export const lobOf = (value: string | null): string => value ?? ''

export async function keepTextIndex(ctx: Cache, tag: string, file: CaFile, versions: readonly IndexedVersion[]): Promise<void> {
  const pieces = new Map<string, Piece>()
  for (const v of versions) {
    const key = pieceKey(tag, v.number)
    let piece = pieces.get(key)
    if (!piece) pieces.set(key, piece = { file: file.name, etag: file.etag, at: {} })
    piece.at[v.id] = [v.entry.offset, v.entry.compressedSize, v.entry.size]
  }
  if (pieces.size > 0) await ctx.cache.put(Object.fromEntries([...pieces].map(([k, p]) => [k, JSON.stringify(p)])))
}

/**
 * A version's text as HTML, or null when the file has none for it or it won't
 * render whole. The reason is logged, and core records that the text is missing.
 */
export async function fetchCaText(stateLink: string, ctx: Cache): Promise<string | null> {
  const named = versionOfUrl(stateLink)
  if (!named) return null
  const { versionId } = named
  const m = /^(\d{4})(\d)[A-Z]+(\d+)\d{2}[A-Z]{3}$/.exec(versionId)!
  const key = pieceKey(`${m[1]}_${m[2]}`, Number(m[3]))
  const stored = (await ctx.cache.list(key)).get(key)
  const piece = stored ? JSON.parse(stored) as Piece : null
  const place = piece?.at[versionId]
  if (!piece || !place) {
    console.warn(`[leginfo] ${versionId}: the bulk file has no text for it`)
    return null
  }
  const xml = await readVersionXml({ name: piece.file, etag: piece.etag }, versionId, { offset: place[0], compressedSize: place[1], size: place[2] })
  try {
    const html = renderCaml(xml)
    const problem = checkTextPreserved(xml, html)
    if (!problem) return html
    console.warn(`[leginfo] ${versionId}: ${problem}`)
  } catch (err) {
    if (!(err instanceof BillXmlError)) throw err
    console.warn(`[leginfo] ${versionId}: ${err.message}`)
  }
  return null
}
