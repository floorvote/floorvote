import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { EditorView } from '@tiptap/pm/view'
import type { Slice } from '@tiptap/pm/model'
import type { Transaction } from '@tiptap/pm/state'
import { closeHistory, undo } from '@tiptap/pm/history'
import { judgePaste, judgePasteAsync, sourceHasPdf, wordCount, MIN_OFFER_WORDS, type BillQuoteSource, type PageAsk } from '../lib/billQuoteMatch'
import { billQuoteLabel, type BillQuote } from '../lib/billQuote'
import { billQuoteNode } from '../lib/billQuoteNode'
import { color, fontSize, fontWeight, radius } from '../styles/tokens'

// Pasting bill text in the composer (#1347). A paste that matches the open
// bill's loaded text lands as text first, in its own transaction, then:
//
// - converts in a second transaction, closed off in the undo history so one
//   undo returns the plain text, with a bar offering Undo and Keep as text, or
// - is offered, with a bar asking "Make it a bill quote?"
//
// Where the pasted text or the quote is moves with later edits (each
// transaction's mapping), and the bar closes when what it is about is gone.
//
// A bill with a PDF version (#1348) is judged after reading the PDF, so there
// the paste lands as text at once and the bar, or the conversion, follows when
// the PDF's text is read (pdf.js loads then, and only then). A PDF with no text
// layer asks for the page instead: a field in the bar, checked against the PDF's
// page count.

/** The bar's state: what was done or offered, and where in the document. */
export type BillQuoteBarState =
  | { kind: 'converted'; quote: BillQuote; older: boolean }
  | { kind: 'offer'; quote: BillQuote; older: boolean; places: number; close: boolean }
  | { kind: 'page'; ask: PageAsk }

type Tracked =
  | { kind: 'converted'; pos: number; text: string; docAfter: EditorView['state']['doc'] }
  | { kind: 'offer'; from: number; to: number; text: string; quote: BillQuote }
  /** A paste of a PDF bill's text, being judged. `id` tells it from a later paste. */
  | { kind: 'pending'; id: number; from: number; to: number; text: string }
  | { kind: 'page'; from: number; to: number; text: string; ask: PageAsk }

const collapse = (s: string) => s.replace(/\s+/g, ' ').trim()

export function useBillQuotePaste(source: (() => BillQuoteSource | null) | undefined) {
  const sourceRef = useRef(source)
  sourceRef.current = source
  const viewRef = useRef<EditorView | null>(null)
  const tracked = useRef<Tracked | null>(null)
  const [state, setState] = useState<BillQuoteBarState | null>(null)
  const pasteId = useRef(0)
  // A PDF read that finishes after the composer is gone changes nothing.
  useEffect(() => () => { tracked.current = null }, [])

  const dismiss = useCallback(() => {
    tracked.current = null
    setState(null)
  }, [])

  /** Replace `[from, to)` with the quote, as its own undo step. */
  const convertRange = useCallback((view: EditorView, from: number, to: number, quote: BillQuote, text: string, older: boolean) => {
    const tr = closeHistory(view.state.tr.replaceRangeWith(from, to, billQuoteNode(view.state.schema, quote)))
    const pos = tr.mapping.map(from, 1)
    view.dispatch(tr)
    // Close the undo step after it too: text typed in the next moments (a PDF's conversion lands late) starts its own.
    view.dispatch(closeHistory(view.state.tr))
    // Where the quote landed: at or just after where the text started.
    let at = -1
    view.state.doc.nodesBetween(Math.max(0, pos - 2), Math.min(view.state.doc.content.size, pos + 2), (node, p) => {
      if (at === -1 && node.type.name === 'billQuote') at = p
    })
    if (at === -1) { tracked.current = null; setState(null); return }
    tracked.current = { kind: 'converted', pos: at, text, docAfter: view.state.doc }
    setState({ kind: 'converted', quote, older })
  }, [])

  /** A PDF bill's paste judged: act on it if it is still the latest paste and its text is still where it landed. */
  const finishPdfPaste = useCallback((id: number, verdict: Awaited<ReturnType<typeof judgePasteAsync>>) => {
    const t = tracked.current
    const view = viewRef.current
    if (!t || t.kind !== 'pending' || t.id !== id || !view || view.isDestroyed) return
    const { from, to, text } = t
    if (verdict.kind === 'none' || to <= from || collapse(view.state.doc.textBetween(from, to, ' ')) !== collapse(text)) { tracked.current = null; return }
    if (verdict.kind === 'convert') convertRange(view, from, to, verdict.quote, text, verdict.older)
    else if (verdict.kind === 'offer') {
      tracked.current = { kind: 'offer', from, to, text, quote: verdict.quote }
      setState({ kind: 'offer', quote: verdict.quote, older: verdict.older, places: verdict.places, close: verdict.close })
    } else {
      tracked.current = { kind: 'page', from, to, text, ask: verdict }
      setState({ kind: 'page', ask: verdict })
    }
  }, [convertRange])

  const handlePaste = useCallback((view: EditorView, event: ClipboardEvent, slice: Slice): boolean => {
    viewRef.current = view
    const data = event.clipboardData
    const text = data?.getData('text/plain') ?? ''
    // A file is the attachments' to take, and with no bill there is nothing to match.
    if (!text.trim() || (data?.files?.length ?? 0) > 0) return false
    const source = sourceRef.current?.() ?? null
    const pdf = sourceHasPdf(source)
    // A bill with a PDF is judged once the PDF is read; one that is HTML only, now.
    const verdict = pdf ? null : judgePaste(text, source)
    if (verdict?.kind === 'none') return false
    if (pdf && wordCount(text) < MIN_OFFER_WORDS) return false

    // The paste lands as text, as the editor's own paste would put it.
    const from = view.state.selection.from
    view.dispatch(view.state.tr.replaceSelection(slice).scrollIntoView().setMeta('paste', true).setMeta('uiEvent', 'paste'))
    const to = view.state.selection.from
    if (!verdict) {
      const id = ++pasteId.current
      tracked.current = { kind: 'pending', id, from, to, text }
      setState(null)
      void judgePasteAsync(text, source).then(v => finishPdfPaste(id, v), () => finishPdfPaste(id, { kind: 'none' }))
    } else if (verdict.kind === 'convert') {
      convertRange(view, from, to, verdict.quote, text, verdict.older)
    } else {
      tracked.current = { kind: 'offer', from, to, text, quote: verdict.quote }
      setState({ kind: 'offer', quote: verdict.quote, older: verdict.older, places: verdict.places, close: verdict.close })
    }
    return true
  }, [convertRange, finishPdfPaste])

  /** Follow each change, and close the bar once what it is about is gone. */
  const onTransaction = useCallback(({ transaction }: { transaction: Transaction }) => {
    const t = tracked.current
    const view = viewRef.current
    if (!t || !view || !transaction.docChanged) return
    if (t.kind === 'converted') {
      const pos = transaction.mapping.mapResult(t.pos, 1)
      if (pos.deleted || view.state.doc.nodeAt(pos.pos)?.type.name !== 'billQuote') { dismiss(); return }
      tracked.current = { ...t, pos: pos.pos }
    } else {
      const from = transaction.mapping.map(t.from, 1)
      const to = transaction.mapping.map(t.to, -1)
      // Pasted text that has been deleted has nothing left to offer a quote for.
      if (to <= from && t.kind !== 'pending') { dismiss(); return }
      tracked.current = { ...t, from, to }
    }
  }, [dismiss])

  /** The offer taken: convert the pasted text where it now is, if it is still what was pasted. */
  const convert = useCallback(() => {
    const t = tracked.current
    const view = viewRef.current
    if (!t || t.kind !== 'offer' || !view) { dismiss(); return }
    const { from, to } = t
    if (to <= from || collapse(view.state.doc.textBetween(from, to, ' ')) !== collapse(t.text)) { dismiss(); return }
    convertRange(view, from, to, t.quote, t.text, state && state.kind !== 'page' ? state.older : false)
    setState(null)
    tracked.current = null
  }, [convertRange, dismiss, state])

  /**
   * The page given for a scan taken: a quote of that page if it is a page of the
   * PDF, else the message to show. The pasted text must still be where it landed.
   */
  const convertPage = useCallback((raw: string): string | null => {
    const t = tracked.current
    const view = viewRef.current
    if (!t || t.kind !== 'page' || !view) { dismiss(); return null }
    const count = t.ask.pageCount
    const page = /^[0-9]{1,6}$/.test(raw.trim()) ? Number(raw.trim()) : NaN
    if (!Number.isInteger(page) || page < 1 || page > count) return count === 1 ? 'Enter page 1.' : `Enter a page from 1 to ${count}.`
    const { from, to } = t
    if (to <= from || collapse(view.state.doc.textBetween(from, to, ' ')) !== collapse(t.text)) { dismiss(); return null }
    const { ask } = t
    tracked.current = null
    convertRange(view, from, to, { docId: ask.docId, page, bill: ask.bill, version: ask.version, text: ask.text }, t.text, ask.older)
    // The member asked for this one: no bar about it.
    setState(null)
    return null
  }, [convertRange, dismiss])

  /** Back to the pasted text: undo the conversion when nothing came after it, else put the text in the quote's place. */
  const revert = useCallback(() => {
    const t = tracked.current
    const view = viewRef.current
    if (t?.kind === 'converted' && view) {
      if (view.state.doc === t.docAfter) {
        undo(view.state, view.dispatch)
      } else {
        const node = view.state.doc.nodeAt(t.pos)
        if (node?.type.name === 'billQuote') {
          const { schema } = view.state
          view.dispatch(view.state.tr.replaceWith(t.pos, t.pos + node.nodeSize, schema.nodes.paragraph.create(null, schema.text(collapse(t.text)))))
        }
      }
    }
    dismiss()
  }, [dismiss])

  return useMemo(() => ({ state, handlePaste, onTransaction, convert, convertPage, revert, dismiss }), [state, handlePaste, onTransaction, convert, convertPage, revert, dismiss])
}

const barButton: React.CSSProperties = {
  fontSize: fontSize.sm,
  padding: '2px 10px',
  background: color.white,
  color: color.textSlate,
  border: `1px solid ${color.claimGlowBorder}`,
  borderRadius: radius.md,
  cursor: 'pointer',
  fontWeight: fontWeight.medium,
}

const barStyle: React.CSSProperties = {
  display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8,
  padding: '6px 10px', fontSize: fontSize.sm, color: color.textSlate,
  background: color.claimHoverBg, borderTop: `1px solid ${color.claimGlowBorder}`,
}

/**
 * A scan's bar (#1348): the PDF has no text to search, so the member says which
 * page the paste is from. A page that isn't one of the PDF's is refused, with
 * why, and nothing is made. Mounted only while the bar is up, so each paste
 * starts with an empty field.
 */
function PageAskBar({ ask, onConvertPage, onDismiss }: { ask: PageAsk; onConvertPage: (raw: string) => string | null; onDismiss: () => void }) {
  const [page, setPage] = useState('')
  const [error, setError] = useState<string | null>(null)
  const fieldId = useId()
  const label = billQuoteLabel({ bill: ask.bill, version: ask.version })
  const submit = () => setError(onConvertPage(page))
  return (
    <div data-testid="bill-quote-bar" role="status" style={barStyle}>
      <span style={{ marginRight: 'auto' }}>
        {`${label}${ask.older ? ', an older version,' : ''} is a scan, so this text can't be found in it. Which page is it from?`}
      </span>
      <label htmlFor={fieldId}>Page</label>
      <input
        id={fieldId}
        type="number"
        inputMode="numeric"
        min={1}
        max={ask.pageCount}
        step={1}
        value={page}
        aria-invalid={error !== null}
        onChange={e => { setPage(e.target.value); setError(null) }}
        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); submit() } }}
        style={{ width: 64, fontSize: fontSize.sm, padding: '2px 6px', border: `1px solid ${color.claimGlowBorder}`, borderRadius: radius.md }}
      />
      <span>{`of ${ask.pageCount}`}</span>
      <button type="button" style={barButton} onClick={submit}>Make it a bill quote</button>
      <button type="button" style={barButton} onClick={onDismiss}>Keep as text</button>
      {error && <span role="alert" style={{ flexBasis: '100%', color: color.textDanger }}>{error}</span>}
    </div>
  )
}

/** The bar under the composer after a bill quote paste: what happened or is offered, and its buttons. */
export function BillQuoteBar({ state, onConvert, onConvertPage, onRevert, onDismiss }: {
  state: BillQuoteBarState | null
  onConvert: () => void
  onConvertPage: (raw: string) => string | null
  onRevert: () => void
  onDismiss: () => void
}) {
  if (!state) return null
  if (state.kind === 'page') return <PageAskBar key={state.ask.text} ask={state.ask} onConvertPage={onConvertPage} onDismiss={onDismiss} />
  // Several places in a PDF are on several pages: the label names no one page.
  const label = billQuoteLabel(state.kind === 'offer' && state.places > 1 ? { ...state.quote, page: undefined } : state.quote)
  const older = state.older ? ', an older version' : ''
  let message: string
  if (state.kind === 'converted') message = `Made a bill quote from ${label}${older}.`
  else if (state.places > 1) message = `This text is in ${label}${older} in ${state.places} places. Make it a bill quote?`
  else if (state.close) message = `This looks like ${label}${older}. Make it a bill quote?`
  else message = `This is from ${label}${older}. Make it a bill quote?`
  return (
    <div data-testid="bill-quote-bar" role="status" style={barStyle}>
      <span style={{ marginRight: 'auto' }}>{message}</span>
      {state.kind === 'converted' ? (
        <>
          <button type="button" style={barButton} onClick={onRevert}>Undo</button>
          <button type="button" style={barButton} onClick={onRevert}>Keep as text</button>
        </>
      ) : (
        <>
          <button type="button" style={barButton} onClick={onConvert}>Make it a bill quote</button>
          <button type="button" style={barButton} onClick={onDismiss}>Keep as text</button>
        </>
      )}
    </div>
  )
}
