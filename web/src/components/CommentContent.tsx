import { useState, useRef, useEffect } from 'react'
import { createPortal } from 'react-dom'
import { MarkdownSummary } from './MarkdownSummary'
import { useInRouterContext, useNavigate } from 'react-router-dom'
import { sanitizeHtml } from '../lib/sanitizeHtml'
import { unwrapDeadClaimLinks } from '../lib/claimLinks'
import { TOOLTIP_STYLE, ROLE_CHIP, tooltipPositionBelow, displayName, sortRoles } from '../lib/chipStyles'
import { color, fontSize, fontWeight, radius } from '../styles/tokens'
import { MENTION_STYLE } from '../../../shared/mentionStyle'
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
  /** The number of the bill whose page this is shown on. A bill quote from another bill shows that bill's chip (#1347). */
  currentBill?: string | null
}

export function CommentContent({ content, users = [], roles = [], fontSize: fontSizeValue = fontSize.base, currentBill }: Props) {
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

  // A posted reply quote links to the comment it quotes (#1344): reachable from the keyboard too.
  useEffect(() => {
    containerRef.current?.querySelectorAll<HTMLElement>('blockquote[data-comment-id]').forEach(q => {
      q.tabIndex = 0
      q.setAttribute('role', 'link')
      q.title = 'Go to the quoted comment'
    })
    // A bill quote (#1347) links to its passage in the bill text.
    containerRef.current?.querySelectorAll<HTMLElement>('blockquote[data-doc-id]').forEach(q => {
      if (billQuoteHashOf(q) === null) return
      q.tabIndex = 0
      q.setAttribute('role', 'link')
      q.title = 'Open this passage in the bill text'
    })
  }, [content])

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

  // A plain click on a reply quote goes to the comment it quotes (#1344), as a #comment-… link does:
  // the page scrolls to it and flashes it. A link inside the quote and a click that selects text keep their own behavior.
  function goToQuotedComment(target: Element, e: { preventDefault(): void }) {
    const quote = target.closest?.('blockquote[data-comment-id]')
    const id = quote?.getAttribute('data-comment-id')
    if (!navigate || !quote || !id || target.closest('a[href]')) return false
    const selected = window.getSelection()
    if (selected && !selected.isCollapsed && quote.contains(selected.anchorNode)) return false
    e.preventDefault()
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
    // A PDF can't highlight its passage (#1348), so the panel shows the quoted text above the page it opens at:
    // handed over with the navigation, since the hash names only the page.
    const read = quote.hasAttribute('data-page') ? readBillQuote(quote) : null
    navigate({ pathname: window.location.pathname, search: window.location.search, hash }, read ? { state: { billQuote: { text: read.text } } } : undefined)
    return true
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key !== 'Enter' || e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    const target = e.target as Element
    if (target.closest?.('blockquote[data-doc-id]') === target) { openBillQuote(target, e); return }
    if (target.closest?.('blockquote[data-comment-id]') !== target) return
    goToQuotedComment(target, e)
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
