import { keywordWithinLimits } from '../../../../shared/keywords'
import type { EditableRow } from '../../components/editableRows'

/**
 * One row of the keyword table. Rows, not the newline-joined string, are the
 * editor's state, so a half-typed or blank row survives a re-render.
 */
export type KeywordRow = { keyword: string } & EditableRow

export function rowsFromKeywords(keywords: string[]): KeywordRow[] {
  return keywords.map(keyword => ({ keyword }))
}

/** The keywords the rows hold: trimmed, blank rows dropped, order kept. */
export function rowsToKeywords(rows: KeywordRow[]): string[] {
  return rows.map(r => r.keyword.trim()).filter(Boolean)
}

/** A pasted list: one keyword per non-empty line. */
export function parseKeywordPaste(text: string): KeywordRow[] {
  return text.replace(/\r/g, '').split('\n').map(l => l.trim()).filter(Boolean).map(keyword => ({ keyword }))
}

type KeywordProblem = 'Duplicate' | 'Too long or too many wildcards'

/**
 * Per-row problems. A duplicate (ignoring case, since matching does) flags every
 * copy. A keyword over the length or wildcard caps is flagged only when it is
 * new: one already saved keeps working, as the server treats it.
 */
export function keywordProblems(saved: readonly string[]) {
  const kept = new Set(saved)
  return (rows: KeywordRow[]): Record<number, KeywordProblem> => {
    const out: Record<number, KeywordProblem> = {}
    const seen = new Map<string, number[]>()
    rows.forEach((r, i) => {
      const k = r.keyword.trim()
      if (!k) return
      const key = k.toLowerCase()
      seen.set(key, [...(seen.get(key) ?? []), i])
      if (!kept.has(k) && !keywordWithinLimits(k)) out[i] = 'Too long or too many wildcards'
    })
    for (const idx of seen.values()) {
      if (idx.length > 1) for (const i of idx) out[i] = 'Duplicate'
    }
    return out
  }
}
