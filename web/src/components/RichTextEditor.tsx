import { useCallback, useEffect, useId, useImperativeHandle, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { EditorContent, EditorContext, ReactRenderer, useEditor } from '@tiptap/react'
import { color, radius, fontSize, fontWeight } from '../styles/tokens'
import { StarterKit } from '@tiptap/starter-kit'
import { ReplyBlockquote, dropEmptyReplyQuotes, replyQuoteContent } from '../lib/replyBlockquote'
import { REPLY_QUOTE_ALLOW, ReplyQuoteLock, quoteDatesOf, setQuoteDates } from '../lib/replyQuoteLock'
import { closeHistory } from '@tiptap/pm/history'
import { Extension } from '@tiptap/core'
import { Placeholder } from '@tiptap/extension-placeholder'
import { Mention } from '@tiptap/extension-mention'
import { FileHandler } from '@tiptap/extension-file-handler'
import type { AttachmentLimits } from '../lib/attachments'
import { DropOverlay, PaperclipIcon, PendingAttachmentRows, useAttachmentUploads } from './ComposerAttachments'
import { Button } from '@/components/tiptap-ui-primitive/button'
import tippy, { type Instance as TippyInstance } from 'tippy.js'
import { MentionSuggestions, type MentionSuggestionsRef } from './MentionSuggestions'
import { apiFetch } from '../lib/api'
import { isMac } from '../lib/tiptap-utils'
import { TOOLTIP_STYLE, ROLE_CHIP, tooltipPositionBelow, displayName, sortRoles } from '../lib/chipStyles'
import { MENTION_STYLE } from '../../../shared/mentionStyle'
import { useUnsavedRegistration } from '../lib/unsavedText'
import { mentionSuggestionItems } from '../lib/mentionItems'
import { useAuth } from '../hooks/useAuth'
import { SR_ONLY } from '../lib/textStyles'
import type { ReplyQuote } from '../lib/replyQuote'
import { BillQuoteNode } from '../lib/billQuoteNode'
import { useBillQuotePaste, BillQuoteBar } from './BillQuotePaste'
import type { BillQuoteSource } from '../lib/billQuoteMatch'

import { Toolbar, ToolbarGroup, ToolbarSeparator } from '@/components/tiptap-ui-primitive/toolbar'
import { MarkButton } from '@/components/tiptap-ui/mark-button'
import { ListDropdownMenu } from '@/components/tiptap-ui/list-dropdown-menu'
import { BlockquoteButton } from '@/components/tiptap-ui/blockquote-button'
import { LinkPopover } from '@/components/tiptap-ui/link-popover'
import { UndoRedoButton } from '@/components/tiptap-ui/undo-redo-button'

import '@/styles/_variables.scss'
import '@/styles/_keyframe-animations.scss'
import '@/components/tiptap-node/blockquote-node/blockquote-node.scss'
import '@/components/tiptap-node/list-node/list-node.scss'
import { isDeadClaimHref, unwrapDeadClaimLinks } from '../lib/claimLinks'

// Strips leading/trailing empty paragraphs (<p></p>, <p><br></p>, whitespace-only)
// from TipTap HTML output before saving.
function trimEdgeParagraphs(html: string): string {
  return html
    .replace(/^(\s*<p>\s*(<br[^>]*>)?\s*<\/p>\s*)+/, '')
    .replace(/(\s*<p>\s*(<br[^>]*>)?\s*<\/p>\s*)+$/, '')
    .trim()
}

// Defined at module level so it isn't recreated on every render.
// Intercepts Tab when the mention suggestion popup is NOT showing (popup handles Tab first).
// In a list: indents the list item. Otherwise: inserts two spaces.
const TabHandler = Extension.create({
  name: 'tabHandler',
  addKeyboardShortcuts() {
    return {
      Tab: () => {
        if (this.editor.commands.sinkListItem('listItem')) return true
        return this.editor.commands.insertContent('  ')
      },
    }
  },
})

interface UserData {
  id: string
  name: string
  email: string
  title: string | null
  roles?: { id: string; name: string }[]
  role?: 'member' | 'admin' | 'owner'
}

interface RoleData {
  id: string
  name: string
  members: Array<{ id: string; name: string; title: string | null }>
}

function useMentionData(enabled: boolean) {
  const [users, setUsers] = useState<UserData[]>([])
  const [roles, setRoles] = useState<RoleData[]>([])

  useEffect(() => {
    if (!enabled) return
    apiFetch<UserData[]>('/users').then(setUsers).catch(() => {})
    apiFetch<RoleData[]>('/roles').then(setRoles).catch(() => {})
  }, [enabled])

  return { users, roles }
}

interface RichTextEditorProps {
  /** `attachmentIds`: the files uploaded for this comment (always empty while `attachments` is off). */
  onSubmit?: (html: string, attachmentIds: string[]) => void | Promise<unknown>
  /**
   * File attachments (#465): the limits from GET /config, or null/absent to
   * leave attachments off. Sets whether the toolbar gets a paperclip and the
   * editor takes dropped and pasted files. Read when the editor is created, so
   * a parent changing it should remount the editor (see BillDetail's key).
   */
  attachments?: AttachmentLimits | null
  onChange?: (html: string) => void
  placeholder?: string
  initialContent?: string
  submitLabel?: string
  onCancel?: () => void
  autoFocus?: boolean
  enableMentions?: boolean
  allowEmpty?: boolean
  disabled?: boolean
  ref?: React.Ref<RichTextEditorHandle>
  /**
   * The open bill's versions and the text the bill text panel has loaded for
   * them (#1347). A paste that matches one becomes a bill quote, or is offered
   * as one. Read at each paste; absent, pastes are plain.
   */
  billQuoteSource?: () => BillQuoteSource | null
  /** When each comment a reply quote may quote was posted, by comment id: the quote's header reads "said on <date>:" (#1344). */
  quoteDates?: ReadonlyMap<string, string>
}

interface MentionTooltipData {
  anchorRect: DOMRect
  type: 'user' | 'role'
  userName?: string
  userTitle?: string | null
  userRoles?: { id: string; name: string }[]
  roleMembers?: Array<{ name: string; title: string | null }>
}

export interface RichTextEditorHandle {
  insertQuote(quote: ReplyQuote): void
}

export function RichTextEditor({ onSubmit, onChange, placeholder = 'Add a comment…', initialContent, submitLabel = 'Post', onCancel, autoFocus, enableMentions = true, allowEmpty = false, disabled = false, attachments, ref, billQuoteSource, quoteDates }: RichTextEditorProps) {
  const [hasContent, setHasContent] = useState(false)
  const uploads = useAttachmentUploads(attachments)
  const uploadsRef = useRef(uploads)
  // Text, or at least one finished file, makes a postable comment.
  const hasFile = uploads.items.some(i => i.status === 'done' && i.id)
  const canPost = hasContent || allowEmpty || hasFile
  uploadsRef.current = uploads
  const attachmentsOn = !!attachments
  const fileInputRef = useRef<HTMLInputElement>(null)
  // dragenter and dragleave also fire for every child the pointer crosses, so count them.
  const dragDepth = useRef(0)
  const [dragging, setDragging] = useState(false)
  const [posting, setPosting] = useState(false)
  const heldNoteId = useId()
  const [postError, setPostError] = useState(false)
  const initialTextRef = useRef('')
  const [editorTooltip, setEditorTooltip] = useState<MentionTooltipData | null>(null)
  const wrapperRef = useRef<HTMLDivElement>(null)
  const { users, roles } = useMentionData(enableMentions)
  const usersRef = useRef(users)
  const rolesRef = useRef(roles)
  usersRef.current = users
  rolesRef.current = roles

  const { user } = useAuth()
  const viewer = user ? { id: user.id, role: user.role } : null
  const viewerRef = useRef(viewer)
  viewerRef.current = viewer
  const billQuotes = useBillQuotePaste(billQuoteSource)
  const billQuoteSourceRef = useRef(billQuoteSource)
  billQuoteSourceRef.current = billQuoteSource

  const editor = useEditor({
    immediatelyRender: true,
    extensions: [
      StarterKit.configure({
        blockquote: false,
        heading: false,
        codeBlock: false,
        horizontalRule: false,
        link: {
          openOnClick: false,
          enableClickSelection: true,
          // A summary citation copied from an older build links to a placeholder hash that opens nothing (#1129):
          // it is kept as plain text, never a link.
          isAllowedUri: (url, ctx) => !isDeadClaimHref(url) && ctx.defaultValidate(url),
        },
      }),
      // Blockquote that also records the comment a reply quote came from (#1344).
      ReplyBlockquote,
      // A passage of the bill pasted in (#1347). Its header names the bill only when it isn't the one this composer is on.
      BillQuoteNode.configure({ currentBill: () => billQuoteSourceRef.current?.()?.billNumber ?? null }),
      // A reply quote's header line and dates, and quoted text that can be trimmed but not added to.
      ReplyQuoteLock,
      Placeholder.configure({ placeholder }),
      TabHandler,
      ...(attachmentsOn ? [FileHandler.configure({
        // Files dropped on the editor itself. (The rest of the composer takes drops through the wrapper.)
        onDrop: (_editor, files) => {
          dragDepth.current = 0
          setDragging(false)
          uploadsRef.current.addFiles(files)
        },
        // A copied spreadsheet range or web image arrives as a picture and its HTML:
        // that is content to paste, not a file to attach. A file on its own is a file.
        onPaste: (_editor, files, html) => {
          if (!html) uploadsRef.current.addFiles(files)
        },
      })] : []),
      ...(enableMentions ? [Mention.configure({
        HTMLAttributes: { class: 'mention' },
        renderHTML({ node }) {
          return [
            'span',
            {
              class: 'mention',
              'data-type': 'mention',
              'data-id': node.attrs.id,
              'data-label': node.attrs.label ?? node.attrs.id,
            },
            `@${node.attrs.label ?? node.attrs.id}`,
          ]
        },
        suggestion: {
          // Let the typed text include an "@" so a full email address can be
          // matched. The space-prefix rule still holds: "a@b.org" mid-word opens nothing.
          // Note: tiptap turns off allowSpaces whenever this is on (we don't set allowSpaces).
          allowToIncludeChar: true,
          items: ({ query }: { query: string }) =>
            mentionSuggestionItems({ query, users: usersRef.current, roles: rolesRef.current, viewer: viewerRef.current }),
          render: () => {
            let component: ReactRenderer<MentionSuggestionsRef> | null = null
            let popup: TippyInstance[] | null = null

            return {
              onStart: (props: any) => {
                component = new ReactRenderer(MentionSuggestions, {
                  props,
                  editor: props.editor,
                })
                if (!props.clientRect) return
                popup = tippy('body', {
                  getReferenceClientRect: props.clientRect,
                  appendTo: () => document.body,
                  content: component.element,
                  showOnCreate: true,
                  interactive: true,
                  trigger: 'manual',
                  placement: 'bottom-start',
                })
              },
              onUpdate: (props: any) => {
                component?.updateProps(props)
                if (popup && props.clientRect) {
                  popup[0].setProps({ getReferenceClientRect: props.clientRect })
                }
              },
              onKeyDown: (props: any) => {
                if (props.event.key === 'Escape') {
                  popup?.[0]?.hide()
                  return true
                }
                return component?.ref?.onKeyDown(props) ?? false
              },
              onExit: () => {
                popup?.[0]?.destroy()
                component?.destroy()
              },
            }
          },
        },
      })] : []),
    ],
    content: initialContent || '',
    editable: !disabled,
    autofocus: autoFocus ? 'end' : false,
    onUpdate: ({ editor: e }) => {
      setHasContent(!!e.getText().trim())
      onChange?.(e.getHTML())
    },
    onCreate: ({ editor: e }) => {
      setHasContent(!!e.getText().trim())
    },
    // The bill quote offer follows the text it is about (#1347).
    onTransaction: billQuotes.onTransaction,
    editorProps: {
      attributes: {
        class: 'comment-editor',
      },
      // Pasted HTML loses a dead citation link before the editor parses it, keeping its text and marks (#1129).
      transformPastedHTML: unwrapDeadClaimLinks,
      // Pasted bill text becomes a bill quote, or is offered as one (#1347).
      handlePaste: billQuotes.handlePaste,
    },
  })

  // A Reply button adds a quote below everything already written (#1344).
  useImperativeHandle(ref, () => ({
    insertQuote(quote: ReplyQuote) {
      if (!editor) return
      const { doc } = editor.state
      const last = doc.lastChild
      // An empty last paragraph (a fresh composer, or the gap left after a quote) is where the quote goes.
      const from = last && last.type.name === 'paragraph' && last.content.size === 0 ? doc.content.size - last.nodeSize : doc.content.size
      // No tiptap/ProseMirror cursor scroll (it measures the cursor's layout, which a test DOM lacks and which can throw
      // after the frame that finishes focus()): scroll the composer itself into view.
      // The quote lock lets only this insert add to a quote. The insert is its own undo step, apart from typing before or after it.
      editor.chain()
        .command(({ tr }) => { closeHistory(tr.setMeta(REPLY_QUOTE_ALLOW, true)); return true })
        .insertContentAt({ from, to: doc.content.size }, replyQuoteContent(quote, enableMentions))
        .focus('end', { scrollIntoView: false })
        .run()
      editor.view.dispatch(closeHistory(editor.state.tr))
      editor.view.dom.scrollIntoView?.({ block: 'nearest' })
    },
  }), [editor, enableMentions])

  // The dates a reply quote's header shows come from the page, not the stored HTML.
  // No transaction when there are none to give, so loading content alone changes nothing.
  useEffect(() => {
    if (!editor || editor.isDestroyed || (!quoteDates?.size && !quoteDatesOf(editor.state).size)) return
    editor.view.dispatch(setQuoteDates(editor.state.tr, quoteDates ?? new Map()))
  }, [editor, quoteDates])

  // Capture the dirty baseline from the editor once it exists, using the same
  // getText() the dirty check uses (block-joined with "\n\n"), so multi-paragraph
  // initial content isn't falsely flagged as unsaved. An effect (not onCreate) so
  // it fires reliably across environments.
  useEffect(() => {
    if (editor) initialTextRef.current = editor.getText().trim()
  }, [editor])

  // `editable` above only applies to the initial useEditor() call — later
  // disabled changes (e.g. demoLocked flipping) need this to keep the editor
  // and the read-only surface in sync.
  useEffect(() => {
    editor?.setEditable(!disabled)
  }, [editor, disabled])

  useUnsavedRegistration({
    isDirty: () => (!!editor && editor.getText().trim() !== initialTextRef.current) || uploadsRef.current.hasFiles,
    reset: () => {
      uploadsRef.current.discard()
      if (onCancel) { onCancel(); return }
      editor?.commands.clearContent()
      setHasContent(false)
    },
  })

  const handleSubmit = useCallback(async () => {
    if (!editor || !onSubmit || disabled || posting) return
    // A reply quote with no text left doesn't post (#1344).
    const html = trimEdgeParagraphs(dropEmptyReplyQuotes(editor.getHTML()))
    const text = (new DOMParser().parseFromString(html, 'text/html').body.textContent ?? '').trim()
    if (!text && !allowEmpty && !uploadsRef.current.ids().length) return
    // The comment can't post while a file is still going up: it would post without it.
    if (uploadsRef.current.uploading) return
    setPosting(true)
    uploadsRef.current.setPosting(true)
    setPostError(false)
    try {
      await onSubmit(html, uploadsRef.current.ids())
    } catch {
      // Keep the draft and its files so the member can try again.
      setPostError(true)
      return
    } finally {
      setPosting(false)
      uploadsRef.current.setPosting(false)
    }
    uploadsRef.current.clear()
    editor.commands.clearContent()
    billQuotes.dismiss()
    setHasContent(false)
  }, [editor, onSubmit, allowEmpty, disabled, posting, billQuotes])

  function handleEditorMouseOver(e: React.MouseEvent) {
    const target = e.target as HTMLElement
    if (!target.dataset.type || target.dataset.type !== 'mention') return
    const dataId = target.dataset.id || ''
    const [type, id] = dataId.split(':')
    const anchorRect = target.getBoundingClientRect()

    if (type === 'role') {
      const role = rolesRef.current.find(r => r.id === id)
      const roleMembers = role && role.members.length > 0
        ? role.members.map(m => ({ name: displayName(m) || m.id, title: m.title }))
        : []
      setEditorTooltip({ anchorRect, type: 'role', roleMembers })
    } else {
      const user = usersRef.current.find(u => u.id === id)
      if (user) {
        setEditorTooltip({ anchorRect, type: 'user', userName: displayName(user), userTitle: user.title, userRoles: user.roles ?? [] })
      } else {
        setEditorTooltip({ anchorRect, type: 'user', userName: target.dataset.label || id, userTitle: null, userRoles: [] })
      }
    }
  }

  // After a row's × the focus would fall to the page: hand it to the next row's ×, else the previous
  // one, else the paperclip. Those elements outlive the removal, so focus them first.
  const removeRow = (key: string) => {
    const buttons = Array.from(wrapperRef.current?.querySelectorAll<HTMLElement>('[data-remove-attachment]') ?? [])
    const at = buttons.findIndex(b => b.dataset.removeAttachment === key)
    const next = buttons[at + 1] ?? buttons[at - 1] ?? wrapperRef.current?.querySelector<HTMLElement>('[aria-label="Attach a file"]')
    next?.focus()
    uploads.remove(key)
  }

  const carriesFiles = (e: React.DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files')

  // Files dropped anywhere on the composer but the editor itself (the editor's own
  // drops arrive through FileHandler). Without this, the browser would open the
  // file in place of the page.
  const dropHandlers = attachmentsOn && !disabled ? {
    onDragEnter: (e: React.DragEvent) => {
      if (!carriesFiles(e)) return
      dragDepth.current += 1
      setDragging(true)
    },
    onDragOver: (e: React.DragEvent) => { if (carriesFiles(e)) e.preventDefault() },
    onDragLeave: (e: React.DragEvent) => {
      if (!carriesFiles(e)) return
      dragDepth.current = Math.max(0, dragDepth.current - 1)
      if (dragDepth.current === 0) setDragging(false)
    },
    onDrop: (e: React.DragEvent) => {
      dragDepth.current = 0
      setDragging(false)
      if (e.defaultPrevented || !carriesFiles(e)) return
      e.preventDefault()
      uploads.addFiles(Array.from(e.dataTransfer.files))
    },
  } : {}

  function handleEditorMouseOut(e: React.MouseEvent) {
    const target = e.target as HTMLElement
    if (target.dataset.type === 'mention') setEditorTooltip(null)
  }

  if (!editor) return null

  return (
    <div
      ref={wrapperRef}
      className="comment-editor-wrapper"
      onKeyDown={(e) => {
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
          e.preventDefault()
          handleSubmit()
        }
      }}
      onMouseOver={handleEditorMouseOver}
      onMouseOut={handleEditorMouseOut}
      {...dropHandlers}
    >
      {dragging && <DropOverlay />}
      <EditorContext.Provider value={{ editor }}>
        <Toolbar>
          <ToolbarGroup>
            <MarkButton type="bold" />
            <MarkButton type="italic" />
            <MarkButton type="strike" />
          </ToolbarGroup>

          <ToolbarSeparator />

          <ToolbarGroup>
            <ListDropdownMenu modal={false} types={['bulletList', 'orderedList']} />
            <BlockquoteButton />
          </ToolbarGroup>

          <ToolbarSeparator />

          <ToolbarGroup>
            <LinkPopover />
          </ToolbarGroup>

          <ToolbarSeparator />

          <ToolbarGroup>
            <UndoRedoButton action="undo" />
            <UndoRedoButton action="redo" />
          </ToolbarGroup>

          {attachmentsOn && (
            <>
              <ToolbarSeparator />
              <ToolbarGroup>
                <Button
                  type="button"
                  variant="ghost"
                  role="button"
                  tabIndex={-1}
                  aria-label="Attach a file"
                  tooltip="Attach a file"
                  disabled={disabled}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <PaperclipIcon className="tiptap-button-icon" />
                </Button>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  hidden
                  aria-hidden="true"
                  tabIndex={-1}
                  onChange={(e) => {
                    uploads.addFiles(Array.from(e.target.files ?? []))
                    e.target.value = ''
                  }}
                />
              </ToolbarGroup>
            </>
          )}
        </Toolbar>

        <EditorContent editor={editor} role="presentation" />
        <BillQuoteBar state={billQuotes.state} onConvert={billQuotes.convert} onConvertPage={billQuotes.convertPage} onDismiss={billQuotes.dismiss} />
        {attachmentsOn && <PendingAttachmentRows items={uploads.items} onRemove={removeRow} />}
        {/* Polite announcements for what the rows show: uploading, then done. Refusals announce themselves. */}
        {attachmentsOn && <div role="status" aria-live="polite" style={SR_ONLY}>{uploads.announcement}</div>}
      </EditorContext.Provider>

      {onSubmit && (
        <div style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'flex-end',
          gap: 8,
          padding: '6px 10px',
          borderTop: `1px solid ${color.surfaceMuted}`,
        }}>
          <span style={{ fontSize: fontSize.sm, color: color.textMuted, marginRight: 'auto' }}>
            {enableMentions && 'Type @ to mention · '}{isMac() ? '⌘↵' : 'Ctrl+Enter'} to {submitLabel.toLowerCase()}
          </span>
          {uploads.uploading && (
            <span id={heldNoteId} style={{ fontSize: fontSize.sm, color: color.textSecondary }}>
              Uploading… {submitLabel} is available when it finishes.
            </span>
          )}
          {postError && (
            <span role="alert" style={{ fontSize: fontSize.sm, color: color.textDanger }}>
              Couldn’t post. Your draft is kept; try again.
            </span>
          )}
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              style={{
                fontSize: fontSize.sm,
                padding: '6px 14px',
                background: 'transparent',
                color: color.textSecondary,
                border: `1px solid ${color.borderDefault}`,
                borderRadius: radius.md,
                cursor: 'pointer',
                fontWeight: fontWeight.medium,
              }}
            >
              Cancel
            </button>
          )}
          <button
            type="button"
            onClick={handleSubmit}
            aria-describedby={uploads.uploading ? heldNoteId : undefined}
            disabled={!canPost || disabled || uploads.uploading || posting}
            style={{
              fontSize: fontSize.sm,
              padding: '6px 18px',
              background: color.linkBlue,
              color: color.textOnFill,
              border: 'none',
              borderRadius: radius.md,
              cursor: (canPost && !disabled && !uploads.uploading) ? 'pointer' : 'not-allowed',
              opacity: (canPost && !disabled && !uploads.uploading) ? 1 : 0.5,
              fontWeight: fontWeight.medium,
            }}
          >
            {submitLabel}
          </button>
        </div>
      )}

      {editorTooltip && (() => {
        const containerRect = wrapperRef.current?.getBoundingClientRect()
        if (!containerRect) return null
        return createPortal(
          <div style={{
            ...TOOLTIP_STYLE,
            ...tooltipPositionBelow(editorTooltip.anchorRect, containerRect),
            whiteSpace: 'normal',
            maxWidth: Math.min(360, containerRect.right - containerRect.left),
            padding: '6px 12px',
          }}>
            {editorTooltip.type === 'user' ? (
              <>
                <div style={{ whiteSpace: 'nowrap' }}>
                  <span style={{ fontWeight: fontWeight.semibold, color: color.tooltipBg }}>{editorTooltip.userName}</span>
                  {editorTooltip.userTitle && (
                    <span style={{ color: color.textMuted, marginLeft: 4 }}>{editorTooltip.userTitle}</span>
                  )}
                </div>
                {editorTooltip.userRoles && editorTooltip.userRoles.length > 0 && (
                  <>
                    <div style={{ fontSize: fontSize.sm, color: color.textMuted, fontWeight: fontWeight.semibold, textTransform: 'uppercase', marginTop: 6, marginBottom: 4 }}>Roles</div>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {sortRoles(editorTooltip.userRoles).map(r => (
                        <span key={r.id} style={ROLE_CHIP}>{r.name}</span>
                      ))}
                    </div>
                  </>
                )}
              </>
            ) : (
              <>
                {editorTooltip.roleMembers && editorTooltip.roleMembers.length > 0 ? (
                  <>
                    <div style={{ fontSize: fontSize.sm, color: color.textMuted, fontWeight: fontWeight.semibold, textTransform: 'uppercase', marginBottom: 4 }}>Members with this role</div>
                    {editorTooltip.roleMembers.map((m, i) => (
                      <div key={i}>
                        <span style={{ fontWeight: fontWeight.semibold, color: color.tooltipBg }}>{m.name}</span>
                        {m.title && (
                          <span style={{ color: color.textMuted, marginLeft: 4 }}>{m.title}</span>
                        )}
                      </div>
                    ))}
                  </>
                ) : (
                  <div style={{ color: color.textMuted, fontStyle: 'italic' }}>No members with this role</div>
                )}
              </>
            )}
          </div>,
          document.body,
        )
      })()}

      <style>{`
        .comment-editor-wrapper {
          border: 1px solid ${color.borderDefault};
          border-radius: 8px;
          background: ${color.white};
          position: relative;
          overflow: hidden;
        }
        /* The shared "fixed"-variant Toolbar switches to position:absolute at
           <=480px so it can pin above the keyboard in the standalone full-screen
           editor. Our inline comment composer reuses that Toolbar, where that rule
           pops the toolbar out of flow (breaking the editor layout and pushing page
           width). Keep it in-flow here: a sticky, horizontally-scrollable row. */
        @media (max-width: 480px) {
          .comment-editor-wrapper .tiptap-toolbar[data-variant="fixed"] {
            position: sticky;
            top: 0;
            height: auto;
            border-top: none;
            border-bottom: 1px solid var(--tt-toolbar-border-color);
            padding: 0 0.5rem;
          }
        }
        .comment-editor-wrapper .tiptap.ProseMirror {
          outline: none;
          min-height: 48px;
          padding: 10px;
          font-size: 13px;
          line-height: 1.5;
          font-family: inherit;
        }
        .comment-editor-wrapper .tiptap.ProseMirror p {
          margin: 0 0 2px;
          font-size: inherit;
          line-height: inherit;
        }
        .comment-editor-wrapper .tiptap.ProseMirror p:not(:first-child) {
          margin-top: 6px;
        }
        .comment-editor-wrapper .tiptap.ProseMirror ul,
        .comment-editor-wrapper .tiptap.ProseMirror ol {
          margin: 4px 0;
          padding-left: 20px;
        }
        .comment-editor-wrapper .tiptap.ProseMirror blockquote {
          border-left: 3px solid ${color.borderStrong};
          margin: 4px 0;
          padding-left: 12px;
          color: ${color.textSecondary};
        }
        /* A bill quote (#1347) in the Honey citation styling, as posted comments show it (CommentContent.tsx). */
        .comment-editor-wrapper .tiptap.ProseMirror blockquote[data-doc-id] {
          border-left: 3px solid ${color.claimUnderline};
          background: ${color.claimHoverBg};
          color: ${color.textSlate};
          border-radius: ${radius.sm}px;
          padding: 4px 10px;
        }
        .comment-editor-wrapper .tiptap.ProseMirror blockquote[data-doc-id] > p:first-child {
          font-size: ${fontSize.sm}px;
          font-weight: ${fontWeight.semibold};
          color: ${color.textSecondary};
        }
        /* No outline on a selected bill quote: right after it converts it is the selection, and it should look as posted.
           Its one control, the options button, shows a focus ring when the keyboard reaches it. */
        .comment-editor-wrapper .tiptap.ProseMirror blockquote[data-doc-id] { position: relative; padding-right: 36px; }
        .comment-editor-wrapper .tiptap.ProseMirror blockquote[data-doc-id].ProseMirror-selectednode { outline: none; }
        .comment-editor-wrapper .tiptap.ProseMirror blockquote[data-doc-id] .bill-quote-options:focus-visible { outline: 2px solid ${color.focusRing}; outline-offset: 1px; }
        /* The editor template draws its own bar with blockquote::before (and an
           .is-empty variant); the border-left above is the only bar here. */
        .comment-editor-wrapper .tiptap.ProseMirror blockquote::before,
        .comment-editor-wrapper .tiptap.ProseMirror blockquote.is-empty::before {
          content: none;
        }
        /* A reply quote's header line (#1344): the author's pill, then " said on Dec 30:", read-only. */
        .comment-editor-wrapper .tiptap.ProseMirror .reply-quote-header {
          cursor: default;
        }
        .comment-editor-wrapper .tiptap.ProseMirror .reply-quote-said {
          color: ${color.textMuted};
        }
        .comment-editor-wrapper .tiptap.ProseMirror p.is-editor-empty:first-child::before {
          content: attr(data-placeholder);
          float: left;
          color: ${color.textMuted};
          pointer-events: none;
          height: 0;
        }
        .comment-editor-wrapper .tiptap.ProseMirror .mention {
          font-weight: ${MENTION_STYLE.weight};
        }
        /* Mention pills come from the shared MENTION_STYLE (role = indigo,
           user = gray) — in lockstep with CommentContent.tsx, ROLE_CHIP, and
           the emails. */
        .comment-editor-wrapper .tiptap.ProseMirror .mention[data-id^="role:"],
        .comment-editor-wrapper .tiptap.ProseMirror .mention[data-id^="admins:"],
        .comment-editor-wrapper .tiptap.ProseMirror .mention[data-id^="everyone:"] {
          background: ${MENTION_STYLE.role.bg};
          color: ${MENTION_STYLE.role.text};
          border-radius: 99px;
          padding: 2px 8px;
        }
        .comment-editor-wrapper .tiptap.ProseMirror .mention[data-id^="user:"] {
          background: ${MENTION_STYLE.user.bg};
          color: ${MENTION_STYLE.user.text};
          border-radius: 4px;
          padding: 1px 6px;
        }
      `}</style>
    </div>
  )
}
