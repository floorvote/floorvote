import { useState, useRef, useEffect } from 'react'
import { createPortal } from 'react-dom'
import { MarkdownSummary } from './MarkdownSummary'
import { useInRouterContext, useNavigate } from 'react-router-dom'
import { sanitizeHtml } from '../lib/sanitizeHtml'
import { unwrapDeadClaimLinks } from '../lib/claimLinks'
import { TOOLTIP_STYLE, ROLE_CHIP, tooltipPositionBelow, displayName, sortRoles } from '../lib/chipStyles'
import { color, fontSize, fontWeight, radius } from '../styles/tokens'
import { MENTION_STYLE } from '../../../shared/mentionStyle'
import { EASE_MS, MOVING_ATTR, REPLY_QUOTE, releaseScrollHolds, canHover, holdReplyQuote, isCollapsible, isDeleted, isOpen, measureReplyQuote, prepareReplyQuote } from '../lib/replyQuoteCollapse'
import { FOLD_FADE_HEIGHT } from './Fold'
import { QUOTE_ATTRS } from '../../../shared/commentQuoteAttrs'
import { billQuoteHashOf, readBillQuote } from '../lib/billQuote'
import { renderBillQuoteHeaders, BILL_CHIP_ATTR } from '../lib/billQuoteHeaders'
import { BillBadge } from './BillBadge'

const ALLOWED_TAGS = ['p', 'strong', 'em', 'a', 'blockquote', 'ul', 'ol', 'li', 'span', 'br', 's']
const ALLOWED_ATTR = ['href', 'target', 'rel', 'data-type', 'data-id', 'data-label', ...QUOTE_ATTRS]

export function sanitize(html: string): string {
  // A summary citation saved from an older build links to a placeholder hash that opens nothing: show its text (#1129).
  return unwrapDeadClaimLinks(sanitizeHtml(html, { allowedTags: ALLOWED_TAGS, allowedAttr: ALLOWED_ATTR }))
}

/**
 * The router's navigate, or null outside a router (a comment rendered on its own).
 * Whether a component is inside a router never changes while it is mounted, so the
 * hook is called on every render or on none.
 */
function useOptionalNavigate(): ReturnType<typeof useNavigate> | null {
  const inRouter = useInRouterContext()
  // eslint-disable-next-line react-hooks/rules-of-hooks
  return inRouter ? useNavigate() : null
}

/**
 * The hash of a link to the page the reader is on (same origin and path, with a
 * hash), or null for any other link. Such a link, such as a pasted passage link
 * (#1129) or a `#comment-…` link, opens in place rather than in a new tab.
 */
export function samePageHash(href: string | null, here: Location = window.location): string | null {
  if (!href) return null
  let url: URL
  try { url = new URL(href, here.href) } catch { return null }
  if (url.origin !== here.origin || url.pathname !== here.pathname || url.hash.length < 2) return null
  return url.hash
}

interface UserData {
  id: string
  name: string
  email: string
  title: string | null
  roles?: { id: string; name: string }[]
}

interface RoleData {
  id: string
  name: string
  members: Array<{ id: string; name: string; email?: string; title: string | null }>
}

interface MentionTooltipData {
  anchorRect: DOMRect
  type: 'user' | 'role'
  userName?: string
  userTitle?: string | null
  userRoles?: { id: string; name: string }[]
  roleFound?: boolean
  roleMembers?: Array<{ name: string; title: string | null }>
}

interface Props {
  content: string
  users?: UserData[]
  roles?: RoleData[]
  fontSize?: number
  /**
   * The comments loaded for this bill, by id, with when each was posted. A reply
   * quote whose original is among them reads "@Name said on Dec 30:"; one whose
   * original is not says "original deleted" (#1345). Left out where the list is not
   * known (a preview, a notification), no quote is judged deleted and none is dated.
   */
  knownComments?: ReadonlyMap<string, { createdAt: string }>
  /** The number of the bill whose page this is shown on. A bill quote from another bill shows that bill's chip (#1347). */
  currentBill?: string | null
}

export function CommentContent({ content, users = [], roles = [], fontSize: fontSizeValue = fontSize.base, knownComments, currentBill }: Props) {
  const [tooltip, setTooltip] = useState<MentionTooltipData | null>(null)
  // The empty spans a bill quote header leaves for its bill chip, each filled with the app's chip below.
  const [billChips, setBillChips] = useState<Array<{ el: HTMLElement; bill: string }>>([])
  const containerRef = useRef<HTMLDivElement>(null)
  const navigate = useOptionalNavigate()
  // The mention the pointer is currently over, so we recompute the tooltip only
  // when it changes (not on every mouseover event within the same chip).
  const hoveredMentionRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    if (!containerRef.current) return
    const knownRoleIds = new Set(roles.map(r => r.id))
    containerRef.current.querySelectorAll<HTMLElement>('span[data-type="mention"][data-id^="role:"]').forEach(span => {
      const roleId = span.dataset.id?.slice('role:'.length)
      if (roleId && !knownRoleIds.has(roleId)) {
        span.style.background = color.surfaceMuted
        span.style.color = color.textMuted
      }
    })
  }, [content, roles])

  // A comment leaving mid-move gives scroll anchoring back and leaves no timer behind. Unmount only: the effect
  // below re-runs whenever the loaded comments change, which must not cut a move short.
  useEffect(() => {
    const root = containerRef.current
    return () => { if (root) releaseScrollHolds(root) }
  }, [])

  // A posted reply quote collapses to a preview and links to the comment it quotes (#1344, #1345):
  // reachable from the keyboard, named for its author, and measured again when the window resizes.
  useEffect(() => {
    const root = containerRef.current
    if (!root) return
    // A bill quote (#1347) links to its passage in the bill text. Set up before the reply-quote early return below,
    // so a comment with a bill quote and no reply quote keeps its keyboard access.
    root.querySelectorAll<HTMLElement>('blockquote[data-doc-id]').forEach(q => {
      if (billQuoteHashOf(q) === null) return
      q.tabIndex = 0
      q.setAttribute('role', 'link')
      q.title = 'Open this passage in the bill text'
    })
    const quotes = Array.from(root.querySelectorAll<HTMLElement>(REPLY_QUOTE))
    quotes.forEach(q => {
      const original = knownComments?.get(q.getAttribute('data-comment-id') ?? '')
      prepareReplyQuote(q, { deleted: !!knownComments && !original, postedAt: original?.createdAt ?? null })
    })
    if (quotes.length === 0) return
    const remeasure = () => quotes.forEach(measureReplyQuote)
    // On a touch screen a tap elsewhere closes a quote the first tap opened.
    const closeTapped = (e: MouseEvent) => {
      quotes.forEach(q => { if (q.hasAttribute('data-tapped') && !q.contains(e.target as Node)) holdReplyQuote(q, 'tapped', false) })
    }
    window.addEventListener('resize', remeasure)
    document.addEventListener('click', closeTapped)
    return () => {
      window.removeEventListener('resize', remeasure)
      document.removeEventListener('click', closeTapped)
    }
  }, [content, knownComments])

  useEffect(() => {
    const spans = Array.from(containerRef.current?.querySelectorAll<HTMLElement>(`span[${BILL_CHIP_ATTR}]`) ?? [])
    setBillChips(prev => (prev.length === 0 && spans.length === 0 ? prev : spans.map(el => ({ el, bill: el.getAttribute(BILL_CHIP_ATTR) ?? '' }))))
  }, [content, currentBill])

  // Dismiss the mention tooltip on scroll/resize, and whenever the pointer
  // leaves the mention in ANY direction. The tooltip is position:fixed at the
  // anchor's coords captured on hover, so a scroll would otherwise strand it in
  // place (the pointer never leaves the mention during a scroll, so no mouseout
  // fires). Capture:true catches scrolls in nested containers.
  //
  // The pointer-leave check is a document-level rect test rather than the
  // container's mouseout/mouseleave: the tooltip is a pointer-events:none portal
  // sitting just below the mention, so moving straight down onto it fires no
  // container mouseout at all (and up/down within a comment can land on
  // sibling text that never crossed the mention edge cleanly). A plain rect
  // test against the anchored mention clears reliably in every direction.
  useEffect(() => {
    if (!tooltip) return
    const dismiss = () => setTooltip(null)
    const onMove = (e: MouseEvent) => {
      const el = hoveredMentionRef.current
      if (!el) { setTooltip(null); return }
      const r = el.getBoundingClientRect()
      if (e.clientX < r.left - 2 || e.clientX > r.right + 2 || e.clientY < r.top - 2 || e.clientY > r.bottom + 2) {
        hoveredMentionRef.current = null
        setTooltip(null)
      }
    }
    window.addEventListener('scroll', dismiss, true)
    window.addEventListener('resize', dismiss)
    document.addEventListener('mousemove', onMove)
    return () => {
      window.removeEventListener('scroll', dismiss, true)
      window.removeEventListener('resize', dismiss)
      document.removeEventListener('mousemove', onMove)
    }
  }, [tooltip])

  const isHtml = /<[a-z][\s\S]*>/i.test(content)

  if (!isHtml) {
    return <MarkdownSummary fontSize={fontSizeValue} color={color.textSlate} lineHeight={1.5} fontFamily="inherit">{content}</MarkdownSummary>
  }

  const html = renderBillQuoteHeaders(sanitize(content), currentBill)

  // Drive the tooltip off mouseover + closest() rather than a per-element
  // mouseout: a tiptap mention can wrap a nested child, so mouseout fires with
  // the child as target and never matches the mention — leaving the tooltip
  // stranded. Here every move re-reads the mention under the pointer; moving off
  // a mention (onto surrounding text, or out of the container) clears it.
  function handleMouseOver(e: React.MouseEvent) {
    const quote = (e.target as Element).closest?.<HTMLElement>(REPLY_QUOTE)
    if (quote && canHover() && !(e.relatedTarget instanceof Node && quote.contains(e.relatedTarget))) holdReplyQuote(quote, 'hover', true)
    const mention = (e.target as HTMLElement).closest<HTMLElement>('[data-type="mention"]')
    if (mention === hoveredMentionRef.current) return
    hoveredMentionRef.current = mention
    if (!mention) {
      setTooltip(null)
      return
    }

    const dataId = mention.dataset.id || ''
    const [type, id] = dataId.split(':')
    const anchorRect = mention.getBoundingClientRect()

    if (type === 'role') {
      const role = roles.find(r => r.id === id)
      const roleMembers = role?.members.map(m => ({ name: displayName(m) || m.id, title: m.title })) ?? []
      setTooltip({ anchorRect, type: 'role', roleFound: role !== undefined, roleMembers })
    } else {
      const user = users.find(u => u.id === id)
      if (user) {
        setTooltip({ anchorRect, type: 'user', userName: displayName(user), userTitle: user.title, userRoles: user.roles ?? [] })
      } else {
        setTooltip({ anchorRect, type: 'user', userName: mention.dataset.label || id, userTitle: null, userRoles: [] })
      }
    }
  }

  function handleMouseOut(e: React.MouseEvent) {
    const quote = (e.target as Element).closest?.<HTMLElement>(REPLY_QUOTE)
    if (quote && !(e.relatedTarget instanceof Node && quote.contains(e.relatedTarget))) holdReplyQuote(quote, 'hover', false)
  }

  // Keyboard focus opens a quote like hover does. Where there is no hover the focus a tap brings does not: the tap opens it.
  function handleFocus(e: React.FocusEvent) {
    const quote = (e.target as Element).closest?.<HTMLElement>(REPLY_QUOTE)
    if (quote && canHover()) holdReplyQuote(quote, 'focus', true)
  }

  function handleBlur(e: React.FocusEvent) {
    const quote = (e.target as Element).closest?.<HTMLElement>(REPLY_QUOTE)
    if (!quote || (e.relatedTarget instanceof Node && quote.contains(e.relatedTarget))) return
    holdReplyQuote(quote, 'focus', false)
    holdReplyQuote(quote, 'tapped', false)
  }

  // A plain click on a reply quote goes to the comment it quotes (#1344), as a #comment-… link does:
  // the page scrolls to it and flashes it. A link inside the quote and a click that selects text keep their own behavior.
  // With no hover (#1345) the first activation opens a collapsed quote and the second goes. A quote of a deleted comment goes nowhere.
  function goToQuotedComment(target: Element, e: { preventDefault(): void }) {
    const quote = target.closest?.<HTMLElement>(REPLY_QUOTE)
    const id = quote?.getAttribute('data-comment-id')
    if (!navigate || !quote || !id || isDeleted(quote) || target.closest('a[href]')) return false
    const goControl = !!target.closest('.reply-quote-go')
    const selected = window.getSelection()
    if (!goControl && selected && !selected.isCollapsed && quote.contains(selected.anchorNode)) return false
    e.preventDefault()
    // The go-to control always goes; a tap elsewhere in a collapsed quote opens it first.
    if (!goControl && !canHover() && isCollapsible(quote) && !isOpen(quote)) {
      holdReplyQuote(quote, 'tapped', true)
      return true
    }
    navigate({ pathname: window.location.pathname, search: window.location.search, hash: `#comment-${id}` })
    return true
  }

  // A plain click on a bill quote (#1347) opens the bill text at its passage, through the passage hash the
  // bill page already follows. Inside a reply quote it is a chip, and opens its passage, not the quoted comment.
  function openBillQuote(target: Element, e: { preventDefault(): void }) {
    const quote = target.closest?.('blockquote[data-doc-id]')
    const hash = quote ? billQuoteHashOf(quote) : null
    if (!navigate || !quote || !hash || target.closest('a[href]')) return false
    const selected = window.getSelection()
    if (selected && !selected.isCollapsed && quote.contains(selected.anchorNode)) return false
    e.preventDefault()
    // Without hover, a chip in a collapsed reply quote follows the quote's two-step rule (#1345): the first tap opens the quote, the second opens the passage.
    const outer = quote.parentElement?.closest<HTMLElement>(REPLY_QUOTE)
    if (outer && !canHover() && isCollapsible(outer) && !isOpen(outer)) {
      holdReplyQuote(outer, 'tapped', true)
      return true
    }
    // A PDF can't highlight its passage (#1348), so the panel shows the quoted text above the page it opens at:
    // handed over with the navigation, since the hash names only the page.
    const read = quote.hasAttribute('data-page') ? readBillQuote(quote) : null
    navigate({ pathname: window.location.pathname, search: window.location.search, hash }, read ? { state: { billQuote: { text: read.text } } } : undefined)
    return true
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key !== 'Enter' || e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    const target = e.target as Element
    if (target.closest?.('blockquote[data-doc-id]') === target) openBillQuote(target, e)
  }

  // A plain click on a link to this page navigates in place (#1129). A modified or middle click keeps the new tab.
  function handleClick(e: React.MouseEvent) {
    if (!navigate || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    if (openBillQuote(e.target as Element, e)) return
    if (goToQuotedComment(e.target as Element, e)) return
    const link = (e.target as Element).closest?.('a[href]')
    if (!link) return
    const hash = samePageHash(link.getAttribute('href'))
    if (hash === null) return
    e.preventDefault()
    navigate({ pathname: window.location.pathname, search: window.location.search, hash })
  }

  function handleMouseLeave() {
    hoveredMentionRef.current = null
    setTooltip(null)
  }

  const containerRect = containerRef.current?.closest('[class*="CARD"], [style]')?.getBoundingClientRect()
    ?? containerRef.current?.getBoundingClientRect()

  return (
    <div
      ref={containerRef}
      onMouseOver={handleMouseOver}
      onMouseOut={handleMouseOut}
      onFocus={handleFocus}
      onBlur={handleBlur}
      onMouseLeave={handleMouseLeave}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      style={{ position: 'relative' }}
    >
      <style>{`
        .comment-html p { margin: 0; }
        .comment-html p + p { margin-top: 4px; }
        .comment-html blockquote {
          margin: 4px 0;
          padding-left: 12px;
          border-left: 3px solid ${color.borderStrong};
          color: ${color.textMuted};
        }
        /* A reply quote (#1345): a gray preview box, one header line ("@Name said on Dec 30:") and three lines
           of text, the text faded where it is cut off as a bill summary's preview is; it opens to its full text.
           Border-box, so the max-height counts the padding once and matches the scrollHeight it opens to.
           Honey stays with citations and bill quotes. */
        .comment-html .reply-quote {
          position: relative;
          box-sizing: border-box;
          overflow: hidden;
          padding: 6px 10px;
          border-radius: 6px;
          background: ${color.surfaceMuted};
          cursor: pointer;
        }
        .reply-quote[data-expanded="false"] { max-height: calc(4.5em + 12px); }
        .reply-quote[data-has-header][data-expanded="false"] { max-height: calc(1.5em + 4px + 4.5em + 12px); }
        /* The fade covers only the last lines of text: an overlay in the box's own color over the bottom padding and
           the bill summary's fade height, so the box's edge, background, and border stay crisp. It eases out while the
           quote opens and back in while it closes, over the height's own duration. */
        .reply-quote[data-overflow="true"]::after {
          content: '';
          position: absolute;
          left: 0;
          right: 0;
          bottom: 0;
          height: calc(${FOLD_FADE_HEIGHT} + 6px);
          background: linear-gradient(to bottom, transparent, ${color.surfaceMuted});
          pointer-events: none;
          transition: opacity ${EASE_MS}ms ease;
        }
        .reply-quote[data-expanded="true"]::after { opacity: 0; }
        /* While a quote opens or closes, no scroll anchoring on its scroll container: it grows downward. */
        [${MOVING_ATTR}] { overflow-anchor: none; }
        .reply-quote[data-deleted="true"] { cursor: default; }
        .reply-quote .reply-quote-go {
          position: absolute;
          top: 4px;
          right: 8px;
          padding: 0;
          border: 0;
          background: none;
          font: inherit;
          font-size: ${fontSize.sm}px;
          color: ${color.linkBlue};
          cursor: pointer;
          user-select: none;
        }
        .reply-quote .reply-quote-go:hover { text-decoration: underline; }
        .reply-quote .reply-quote-go:focus-visible { outline: 2px solid ${color.focusRing}; outline-offset: 1px; }
        .reply-quote .reply-quote-note { font-style: italic; margin-left: 4px; }
        @media (prefers-reduced-motion: reduce) { .reply-quote, .reply-quote::after { transition: none !important; } }
        /* A bill quote (#1347): the Honey citation styling, so it never looks like a comment's gray quote. */
        .comment-html blockquote[data-doc-id] {
          border-left: 3px solid ${color.claimUnderline};
          background: ${color.claimHoverBg};
          color: ${color.textSlate};
          border-radius: ${radius.sm}px;
          padding: 4px 10px;
          cursor: pointer;
        }
        .comment-html blockquote[data-doc-id] > p:first-child {
          font-size: ${fontSize.sm}px;
          font-weight: ${fontWeight.semibold};
          color: ${color.textSecondary};
        }
        .comment-html blockquote[data-doc-id]:focus-visible { outline: 2px solid ${color.focusRing}; outline-offset: 1px; }
        /* Inside a reply quote, a bill quote is a chip: its label, not its passage. */
        .comment-html blockquote[data-comment-id] blockquote[data-doc-id] {
          display: inline-block;
          margin: 2px 0;
          padding: 0 8px;
          border: 1px solid ${color.claimUnderlineRest};
          border-radius: ${radius.xl}px;
        }
        .comment-html blockquote[data-comment-id] blockquote[data-doc-id] > p:not(:first-child) { display: none; }
        .comment-html ul, .comment-html ol { margin: 4px 0 4px 18px; padding: 0; }
        .comment-html li { margin: 2px 0; }
        .comment-html a { color: ${color.linkBlue}; text-decoration: none; }
        .comment-html a:hover { text-decoration: underline; }
        .comment-html span[data-type="mention"] {
          font-weight: ${MENTION_STYLE.weight};
          cursor: default;
        }
        /* Mention pills come from the shared MENTION_STYLE (role = indigo,
           user = gray) so posted comments, the composer (RichTextEditor.tsx),
           the notifications panel, and the emails can't drift. */
        .comment-html span[data-type="mention"][data-id^="role:"],
        .comment-html span[data-type="mention"][data-id^="admins:"],
        .comment-html span[data-type="mention"][data-id^="everyone:"] {
          background: ${MENTION_STYLE.role.bg};
          color: ${MENTION_STYLE.role.text};
          border-radius: 99px;
          padding: 2px 8px;
        }
        .comment-html span[data-type="mention"][data-id^="user:"] {
          background: ${MENTION_STYLE.user.bg};
          color: ${MENTION_STYLE.user.text};
          border-radius: 4px;
          padding: 1px 6px;
        }
      `}</style>
      <div
        className="comment-html"
        style={{ fontSize: fontSizeValue, color: color.textSlate, lineHeight: 1.5, fontFamily: 'inherit' }}
        dangerouslySetInnerHTML={{ __html: html }}
      />
      {billChips.map(({ el, bill }, i) => el.isConnected && createPortal(<BillBadge billNumber={bill} mini />, el, `${bill}-${i}`))}
      {tooltip && containerRect && createPortal(
        <div style={{
          ...TOOLTIP_STYLE,
          ...tooltipPositionBelow(tooltip.anchorRect, containerRect),
          whiteSpace: 'normal',
          maxWidth: Math.min(360, containerRect.right - containerRect.left),
          padding: '6px 12px',
        }}>
          {tooltip.type === 'user' ? (
            <>
              <div style={{ whiteSpace: 'nowrap' }}>
                <span style={{ fontWeight: fontWeight.semibold, color: color.tooltipBg }}>{tooltip.userName}</span>
                {tooltip.userTitle && (
                  <span style={{ color: color.textMuted, marginLeft: 4 }}>{tooltip.userTitle}</span>
                )}
              </div>
              {tooltip.userRoles && tooltip.userRoles.length > 0 && (
                <>
                  <div style={{ fontSize: fontSize.sm, color: color.textMuted, fontWeight: fontWeight.semibold, textTransform: 'uppercase', marginTop: 6, marginBottom: 4 }}>Roles</div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {sortRoles(tooltip.userRoles).map(r => (
                      <span key={r.id} style={ROLE_CHIP}>{r.name}</span>
                    ))}
                  </div>
                </>
              )}
            </>
          ) : (
            <>
              {tooltip.roleFound === false ? (
                <div style={{ color: color.textMuted, fontStyle: 'italic' }}>This role no longer exists</div>
              ) : (
                <>
                  {tooltip.roleMembers && tooltip.roleMembers.length > 0 ? (
                    <>
                      <div style={{ fontSize: fontSize.sm, color: color.textMuted, fontWeight: fontWeight.semibold, textTransform: 'uppercase', marginBottom: 4 }}>Members with this role</div>
                      {tooltip.roleMembers.map((m, i) => (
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
            </>
          )}
        </div>,
        document.body,
      )}
    </div>
  )
}
