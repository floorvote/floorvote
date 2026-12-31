import { useCallback, useMemo, useRef, useState } from 'react'
import type { EditorView } from '@tiptap/pm/view'
import type { Slice } from '@tiptap/pm/model'
import type { Transaction } from '@tiptap/pm/state'
import { closeHistory, undo } from '@tiptap/pm/history'
import { judgePaste, type BillQuoteSource } from '../lib/billQuoteMatch'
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

/** The bar's state: what was done or offered, and where in the document. */
export type BillQuoteBarState =
  | { kind: 'converted'; quote: BillQuote; older: boolean }
  | { kind: 'offer'; quote: BillQuote; older: boolean; places: number; close: boolean }

type Tracked =
  | { kind: 'converted'; pos: number; text: string; docAfter: EditorView['state']['doc'] }
  | { kind: 'offer'; from: number; to: number; text: string; quote: BillQuote }

const collapse = (s: string) => s.replace(/\s+/g, ' ').trim()

export function useBillQuotePaste(source: (() => BillQuoteSource | null) | undefined) {
  const sourceRef = useRef(source)
  sourceRef.current = source
  const viewRef = useRef<EditorView | null>(null)
  const tracked = useRef<Tracked | null>(null)
  const [state, setState] = useState<BillQuoteBarState | null>(null)

  const dismiss = useCallback(() => {
    tracked.current = null
    setState(null)
  }, [])

  /** Replace `[from, to)` with the quote, as its own undo step. */
  const convertRange = useCallback((view: EditorView, from: number, to: number, quote: BillQuote, text: string, older: boolean) => {
    const tr = closeHistory(view.state.tr.replaceRangeWith(from, to, billQuoteNode(view.state.schema, quote)))
    const pos = tr.mapping.map(from, 1)
    view.dispatch(tr)
    // Where the quote landed: at or just after where the text started.
    let at = -1
    view.state.doc.nodesBetween(Math.max(0, pos - 2), Math.min(view.state.doc.content.size, pos + 2), (node, p) => {
      if (at === -1 && node.type.name === 'billQuote') at = p
    })
    if (at === -1) { tracked.current = null; setState(null); return }
    tracked.current = { kind: 'converted', pos: at, text, docAfter: view.state.doc }
    setState({ kind: 'converted', quote, older })
  }, [])

  const handlePaste = useCallback((view: EditorView, event: ClipboardEvent, slice: Slice): boolean => {
    viewRef.current = view
    const data = event.clipboardData
    const text = data?.getData('text/plain') ?? ''
    // A file is the attachments' to take, and with no bill there is nothing to match.
    if (!text.trim() || (data?.files?.length ?? 0) > 0) return false
    const verdict = judgePaste(text, sourceRef.current?.() ?? null)
    if (verdict.kind === 'none') return false

    // The paste lands as text, as the editor's own paste would put it.
    const from = view.state.selection.from
    view.dispatch(view.state.tr.replaceSelection(slice).scrollIntoView().setMeta('paste', true).setMeta('uiEvent', 'paste'))
    const to = view.state.selection.from
    if (verdict.kind === 'convert') {
      convertRange(view, from, to, verdict.quote, text, verdict.older)
    } else {
      tracked.current = { kind: 'offer', from, to, text, quote: verdict.quote }
      setState({ kind: 'offer', quote: verdict.quote, older: verdict.older, places: verdict.places, close: verdict.close })
    }
    return true
  }, [convertRange])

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
      tracked.current = { ...t, from: transaction.mapping.map(t.from, 1), to: transaction.mapping.map(t.to, -1) }
    }
  }, [dismiss])

  /** The offer taken: convert the pasted text where it now is, if it is still what was pasted. */
  const convert = useCallback(() => {
    const t = tracked.current
    const view = viewRef.current
    if (!t || t.kind !== 'offer' || !view) { dismiss(); return }
    const { from, to } = t
    if (to <= from || collapse(view.state.doc.textBetween(from, to, ' ')) !== collapse(t.text)) { dismiss(); return }
    convertRange(view, from, to, t.quote, t.text, state?.older ?? false)
    setState(null)
    tracked.current = null
  }, [convertRange, dismiss, state])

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

  return useMemo(() => ({ state, handlePaste, onTransaction, convert, revert, dismiss }), [state, handlePaste, onTransaction, convert, revert, dismiss])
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

/** The bar under the composer after a bill quote paste: what happened or is offered, and its buttons. */
export function BillQuoteBar({ state, onConvert, onRevert, onDismiss }: {
  state: BillQuoteBarState | null
  onConvert: () => void
  onRevert: () => void
  onDismiss: () => void
}) {
  if (!state) return null
  const label = billQuoteLabel(state.quote)
  const older = state.older ? ', an older version' : ''
  let message: string
  if (state.kind === 'converted') message = `Made a bill quote from ${label}${older}.`
  else if (state.places > 1) message = `This text is in ${label}${older} in ${state.places} places. Make it a bill quote?`
  else if (state.close) message = `This looks like ${label}${older}. Make it a bill quote?`
  else message = `This is from ${label}${older}. Make it a bill quote?`
  return (
    <div
      data-testid="bill-quote-bar"
      role="status"
      style={{
        display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8,
        padding: '6px 10px', fontSize: fontSize.sm, color: color.textSlate,
        background: color.claimHoverBg, borderTop: `1px solid ${color.claimGlowBorder}`,
      }}
    >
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
