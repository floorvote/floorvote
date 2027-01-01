import { useRef, useState } from 'react'
import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react'
import { closeHistory } from '@tiptap/pm/history'
import { billQuoteHeader } from '../lib/billQuote'
import { BillBadge } from './BillBadge'
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from './tiptap-ui-primitive/dropdown-menu'
import { color, fontSize, radius } from '../styles/tokens'

/** The bill quote's words back as one plain paragraph, what `keepAsText` puts in its place. */
const collapse = (s: string) => s.replace(/\s+/g, ' ').trim()

/**
 * A bill quote in the composer (#1347), as a posted comment shows it: the header "From the bill text
 * (<version>)" (with the bill's chip when it is another bill's text), then the passage. A small "…" button at
 * the top right opens a menu whose one item, "Keep as text", puts the pasted text back in the quote's place.
 * The menu is the only control: deleting the quote is Backspace or Delete, and the editor's undo still returns
 * a conversion to the plain text.
 */
export function BillQuoteNodeView({ node, editor, getPos, extension }: NodeViewProps) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  // Set when "Keep as text" closes the menu: the quote is gone, so focus goes to the editor, not the button.
  const selected = useRef(false)
  const { docId, start, end, page, bill, version, text, pasted, joinBefore } = node.attrs as { docId: string; start: number | null; end: number | null; page: number | null; bill: string; version: string; text: string; pasted: string; joinBefore: boolean }
  const { chip, detail } = billQuoteHeader({ bill, version, page }, (extension.options as { currentBill?: () => string | null }).currentBill?.() ?? null)

  /**
   * The pasted words back where the quote is. Converting a paste made the paragraph it landed in the
   * text before it (when there was any), the quote, and the text after it (always a paragraph, maybe empty):
   * so the words go back on the end of the text before, when there was some, else the start of the paragraph
   * after, and those are joined again. A quote with no pasted words (one loaded from a comment) gets a
   * paragraph of its own, touching nothing around it.
   */
  const keepAsText = () => {
    selected.current = true
    const pos = getPos()
    if (typeof pos !== 'number') return
    const words = collapse(pasted || text)
    const { schema, doc } = editor.state
    const para = schema.nodes.paragraph
    const before = doc.resolve(pos).nodeBefore
    const after = doc.resolve(pos + node.nodeSize).nodeAfter
    const tr = editor.state.tr.delete(pos, pos + node.nodeSize)
    if (pasted && joinBefore && before?.type === para) {
      if (words) tr.insertText(words, pos - 1)
      if (after?.type === para) tr.join(pos + words.length)
    } else if (pasted && after?.type === para) {
      if (words) tr.insertText(words, pos + 1)
    } else {
      tr.insert(pos, para.create(null, words ? schema.text(words) : undefined))
    }
    // Its own undo step, so the editor's undo returns to the quote.
    editor.view.dispatch(closeHistory(tr).scrollIntoView())
    editor.view.focus()
  }

  return (
    <NodeViewWrapper
      as="blockquote"
      contentEditable={false}
      data-doc-id={docId}
      data-start={start ?? undefined}
      data-end={end ?? undefined}
      data-page={page ?? undefined}
      data-bill={bill}
      data-version={version || undefined}
    >
      <p>
        From the bill text
        {chip && <> of <span data-bill-chip={chip}><BillBadge billNumber={chip} mini /></span></>}
        {detail && ` (${detail})`}
      </p>
      <p>{text}</p>
      <div style={{ position: 'absolute', top: 2, right: 4 }}>
        <DropdownMenu modal={false} open={open} onOpenChange={setOpen}>
          <DropdownMenuTrigger asChild>
            <button
              ref={trigger}
              type="button"
              className="bill-quote-options"
              aria-label="Bill quote options"
              style={{
                border: 'none', background: 'transparent', cursor: 'pointer', lineHeight: 1,
                padding: '2px 6px', borderRadius: radius.sm, color: color.textSecondary,
                fontSize: fontSize.base, fontFamily: 'inherit',
              }}
            >
              …
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            // Closing the menu without choosing (Escape, a click away) puts focus back on the button.
            onCloseAutoFocus={e => { e.preventDefault(); if (!selected.current) trigger.current?.focus() }}
          >
            <DropdownMenuItem onSelect={keepAsText}>Keep as text</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </NodeViewWrapper>
  )
}
