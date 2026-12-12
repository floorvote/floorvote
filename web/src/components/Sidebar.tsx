import { NavLink, Link, useNavigate, useLocation } from 'react-router-dom'
import { billsChipSelection, prioritizedChipSelection } from '../pages/BillList/billsQuery'
import { useAuth } from '../hooks/useAuth'
import { apiFetch } from '../lib/api'
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { usePolling } from '../hooks/usePolling'
import { useRegisterSidebarRefresh } from '../context/SidebarRefreshContext'
import { Wordmark } from './Wordmark'
import { PRODUCT_NAME } from '../../../shared/brand'
import { billDisplayTitle } from '../../../shared/billTitle'
import { FeedbackModal } from './FeedbackModal'
import { OperatorBranding } from './OperatorBranding'
import { useBillTooltip, type TooltipBill } from './BillHoverTooltip'
import { useVerticalResize, ResizeHandle } from './ResizeHandle'
import { CompactPrioritySelect } from './CompactPrioritySelect'
import { endedSessionLabel } from '../lib/endedSession'
import { HoverTooltip } from './HoverTooltip'
import { countBadge } from '../lib/chipStyles'
import { billUrl } from '../lib/sessionSlug'
import { isModuleEnabled } from '../lib/modules'
import { isModifiedClick, maybeOpenInNewTab } from '../lib/modifierClick'
import { useNotifications } from '../context/NotificationsContext'
import { useFeedUnread } from '../context/FeedUnreadContext'
import { useDemo } from '../context/DemoContext'
import { useMultiState } from '../context/ConfigContext'
import { useDiscussionOn } from '../hooks/useDiscussionOn'
import { NotificationsSlideOver } from './NotificationsSlideOver'
import type { PopPanelHandle } from './ui/PopPanel'
import { PinnedShadow } from './ui/PinnedShadow'
import { useScrolledUnder } from '../hooks/useScrolledUnder'
import { color, radius, fontSize, fontWeight, shadow, BRAND_FONT } from '../styles/tokens'
import { SR_ONLY } from '../lib/textStyles'
import { CustomizeSidebar } from './sidebar/CustomizeSidebar'
import { SidebarLinks } from './sidebar/SidebarLinks'
import { BillBadge } from './BillBadge'
import { PriorityChip } from './sidebar/PriorityChip'
import { VoteButton } from './sidebar/VoteButton'
import { UserCard } from './sidebar/UserCard'
import { ProfilePrompt } from './sidebar/ProfilePrompt'
import { MembersPopup } from './sidebar/MembersPopup'
import { DEFAULT_ORG_NOUN, orgRolesLabel } from '../lib/orgNoun'
import { HearingRow } from './sidebar/HearingRow'
import { calendarChipLabel, showCustomizeControl } from './sidebar/helpers'
import type { SidebarProps, SidebarData, Stats, Config, Member } from './sidebar/types'
import { billsListPath } from '../../../shared/billFilter'

// The sidebar's New matches chip links to the Bills list filtered to new matches.
const NEW_MATCHES_PATH = billsListPath({ newMatches: true })

// Re-exported for consumers/tests that import these from the Sidebar module.
export { formatHearingTime } from '../lib/hearingTime'
export { calendarChipLabel, showCustomizeControl }

const DEFAULT_WIDTH = 230
const MIN_WIDTH = 230
const MAX_WIDTH = 400

/** The `<aside>`'s id, named by the mobile drawer tab's aria-controls. */
const SIDEBAR_ID = 'app-sidebar'

/** Stroke icon for the drawer tab's open state. */
function CloseIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  )
}

export function Sidebar({ isOpen, onClose, onOpen, containerRef }: SidebarProps) {
  const { user, clearUser } = useAuth()
  const { demoMode } = useDemo()
  const { hasUnread, visitHadUnread } = useFeedUnread()
  const isAdmin = user?.role === 'admin' || user?.role === 'owner'
  const location = useLocation()
  const isOnAccount = location.pathname === '/account'
  const [stats, setStats] = useState<Stats | null>(null)
  const [config, setConfig] = useState<Config | null>(null)
  const [sidebarData, setSidebarData] = useState<SidebarData | null>(null)
  const [showFeedback, setShowFeedback] = useState(false)
  // Status text for the polite live region below — announces optimistic
  // vote/priority saves (and rollbacks) to screen-reader users, who otherwise
  // get no feedback from a purely visual optimistic UI update.
  const [liveMessage, setLiveMessage] = useState('')
  const [members, setMembers] = useState<Member[] | null>(null)
  const { unreadCount } = useNotifications()
  // Comments and member votes, unless the operator turned them off (#1172). Off, no bell and no vote buttons.
  const discussionOn = useDiscussionOn()
  const canVoteHere = user?.canVote === true && discussionOn
  const [showNotifications, setShowNotifications] = useState(false)
  const bellRef = useRef<HTMLButtonElement>(null)
  const notifPanelRef = useRef<PopPanelHandle>(null)
  const [showMembersPopup, setShowMembersPopup] = useState(false)
  const customizeBtnRef = useRef<HTMLButtonElement>(null)
  const customizePanelRef = useRef<PopPanelHandle>(null)
  const [showCustomize, setShowCustomize] = useState(false)
  const [customizeRect, setCustomizeRect] = useState<DOMRect | null>(null)
  const { onEnter, onMove, onLeave, tooltip } = useBillTooltip()
  const multiState = useMultiState()
  const sidebarCursorRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 })
  const [navHover, setNavHover] = useState<string | null>(null)
  // Widget-header hover affordances. `unvotedChipHover` takes precedence over
  // `priorityHeaderHover` so the two highlights are mutually exclusive.
  const [priorityHeaderHover, setPriorityHeaderHover] = useState(false)
  const [unvotedChipHover, setUnvotedChipHover] = useState(false)
  // Own hover state for the prioritized-bills widget's leftmost count chip —
  // mirrors billsChipHover/newChipHover below, giving the chip its own orange
  // highlight independent of the header row's melt-on-hover behavior.
  const [priorityChipHover, setPriorityChipHover] = useState(false)
  const [newChipHover, setNewChipHover] = useState(false)
  const [billsChipHover, setBillsChipHover] = useState(false)
  const [hearingsHeaderHover, setHearingsHeaderHover] = useState(false)
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const tooltipLastHiddenRef = useRef<number>(0)
  const tooltipActiveRef = useRef<boolean>(false)
  const navigate = useNavigate()
  const billsTo = sessionStorage.getItem('lastBillsUrl') ?? '/bills'
  // Persistent orange highlight on the Bills count chips: lit only when the
  // current view is exactly that chip's canonical destination (all bills vs.
  // new matches). See billsChipSelection.
  const billsChips = billsChipSelection(location.pathname, location.search)
  // Same persistent-highlight idea, for the prioritized-bills widget's own
  // count chip and "N unvoted" chip. See prioritizedChipSelection.
  const prioritizedChips = prioritizedChipSelection(location.pathname, location.search)
  const membersButtonRef = useRef<HTMLDivElement>(null)
  // Each widget's list is independently resizable. The whole widget area
  // scrolls (see the scroll region in the JSX), so there's no shared budget to
  // juggle between widgets — a handle only clamps its own list to that list's
  // content height, so the grip can never be dragged past the end of content.
  const priorityScrollRef = useRef<HTMLDivElement>(null)
  const {
    height: priorityListMaxHeight,
    hasResized: priorityListHasResized,
    handlePointerDown: handlePriorityListResize,
  } = useVerticalResize(320, 80, () => priorityScrollRef.current?.scrollHeight ?? Infinity)
  const [priorityListHasOverflow, setPriorityListHasOverflow] = useState(false)

  const hearingsScrollRef = useRef<HTMLDivElement>(null)
  const {
    height: hearingsListMaxHeight,
    hasResized: hearingsListHasResized,
    handlePointerDown: handleHearingsListResize,
  } = useVerticalResize(240, 80, () => hearingsScrollRef.current?.scrollHeight ?? Infinity)
  const [hearingsListHasOverflow, setHearingsListHasOverflow] = useState(false)

  // Pinned-header drop shadows for the widgets — shown once each list scrolls.
  // Re-bind when each list appears (the widgets render only after data loads).
  const priorityScrolled = useScrolledUnder(() => priorityScrollRef.current, [sidebarData?.priorityBills.length])
  const hearingsScrolled = useScrolledUnder(() => hearingsScrollRef.current, [sidebarData?.upcomingHearings.length])

  // Persisted sidebar width
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    try { return parseInt(localStorage.getItem('sidebarWidth') ?? String(DEFAULT_WIDTH)) || DEFAULT_WIDTH } catch { return DEFAULT_WIDTH }
  })

  // Drag-to-resize
  function startResize(e: React.PointerEvent) {
    e.preventDefault()
    const startX = e.clientX
    const startWidth = sidebarWidth

    function onPointerMove(ev: PointerEvent) {
      const newWidth = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, startWidth + ev.clientX - startX))
      setSidebarWidth(newWidth)
    }

    function onPointerUp() {
      setSidebarWidth(w => { try { localStorage.setItem('sidebarWidth', String(w)) } catch {} return w })
      document.removeEventListener('pointermove', onPointerMove)
      document.removeEventListener('pointerup', onPointerUp)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }

    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    document.addEventListener('pointermove', onPointerMove)
    document.addEventListener('pointerup', onPointerUp)
  }

  async function handleLogout() {
    await apiFetch('/auth/logout', { method: 'POST' }).catch(() => {})
    clearUser()
    navigate('/login')
  }

  async function fetchStats() {
    const data = await apiFetch<Stats>('/stats')
    setStats(data)
  }

  async function fetchSidebarData() {
    const data = await apiFetch<SidebarData>('/stats/sidebar')
    setSidebarData(data)
  }

  async function fetchConfig() {
    const data = await apiFetch<Config>('/config')
    setConfig(data)
    document.title = data.associationName
      ? `${PRODUCT_NAME}: ${data.associationName}`
      : PRODUCT_NAME
  }

  const { forceRefresh: forceRefreshStats } = usePolling(fetchStats, 30_000)
  const { forceRefresh: forceRefreshSidebarData } = usePolling(fetchSidebarData, 30_000)

  useRegisterSidebarRefresh(useCallback(() => {
    forceRefreshStats()
    forceRefreshSidebarData()
    void fetchConfig()
  }, [forceRefreshStats, forceRefreshSidebarData]))

  useLayoutEffect(() => {
    const el = priorityScrollRef.current
    if (el) setPriorityListHasOverflow(el.scrollHeight > el.clientHeight)
  }, [priorityListMaxHeight, sidebarData?.priorityBillCount])

  useLayoutEffect(() => {
    const el = hearingsScrollRef.current
    if (el) setHearingsListHasOverflow(el.scrollHeight > el.clientHeight)
  }, [hearingsListMaxHeight, sidebarData?.upcomingHearings.length])

  useEffect(() => { void fetchStats() }, [])
  useEffect(() => { void fetchSidebarData() }, [])

  // Close mobile drawer whenever the route changes — intentionally omits isOpen/onClose to avoid re-running on every render
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (isOpen) onClose() }, [location.pathname])

  useEffect(() => { void fetchConfig().catch(() => {}) }, [])

  async function handleMembersClick() {
    if (isAdmin) {
      navigate('/admin/members')
      onClose()
      return
    }
    if (members === null) {
      const data = await apiFetch<Member[]>('/users').catch(() => [] as Member[])
      setMembers(data)
    }
    setShowMembersPopup(p => !p)
  }

  async function handleSidebarVote(billId: string, pos: 'support' | 'neutral' | 'oppose') {
    if (!sidebarData) return
    const bill = sidebarData.priorityBills.find(b => b.id === billId)
    if (!bill) return
    const prevVote = bill.myVote
    const isToggle = prevVote === pos
    const billNumber = bill.billNumber

    // Optimistic update
    setSidebarData(prev => {
      if (!prev) return prev
      const updatedBills = prev.priorityBills.map(b =>
        b.id === billId ? { ...b, myVote: isToggle ? null : pos } : b
      )
      const unvotedDelta = isToggle ? 1 : prevVote ? 0 : -1
      return { ...prev, priorityBills: updatedBills, unvotedPriorityCount: prev.unvotedPriorityCount + unvotedDelta }
    })
    window.dispatchEvent(new CustomEvent('bill-vote-changed', { detail: { billId, newVote: isToggle ? null : pos, prevVote: prevVote || null } }))

    try {
      if (isToggle) {
        await apiFetch(`/bills/${billId}/votes`, { method: 'DELETE' })
      } else {
        await apiFetch(`/bills/${billId}/votes`, { method: 'POST', body: JSON.stringify({ position: pos }) })
      }
      setLiveMessage(isToggle ? `Removed your vote on ${billNumber}` : `Voted ${pos} on ${billNumber}`)
    } catch {
      // Revert on failure
      setSidebarData(prev => {
        if (!prev) return prev
        const revertedBills = prev.priorityBills.map(b =>
          b.id === billId ? { ...b, myVote: prevVote } : b
        )
        const unvotedDelta = isToggle ? -1 : prevVote ? 0 : 1
        return { ...prev, priorityBills: revertedBills, unvotedPriorityCount: prev.unvotedPriorityCount + unvotedDelta }
      })
      setLiveMessage(`Couldn't save your vote on ${billNumber}`)
    }
  }

  function handleSidebarPriorityChange(billId: string, newPriority: 'high' | 'medium' | 'low' | null) {
    // CompactPrioritySelect only calls onChange after its own PATCH request has
    // already resolved (see its onChange handler), so there's no failure path
    // to announce here — just the successful new state.
    setLiveMessage(newPriority ? `Priority set to ${newPriority}` : 'Priority removed')
    setSidebarData(prev => {
      if (!prev) return prev
      if (newPriority === null) {
        return {
          ...prev,
          priorityBills: prev.priorityBills.filter(b => b.id !== billId),
          priorityBillCount: prev.priorityBillCount - 1,
        }
      }
      return {
        ...prev,
        priorityBills: prev.priorityBills.map(b => b.id === billId ? { ...b, priority: newPriority } : b),
      }
    })
  }

  function handleBillTitleEnter(bill: TooltipBill, e: React.MouseEvent<HTMLElement>) {
    sidebarCursorRef.current = { x: e.clientX, y: e.clientY }
    const instant = tooltipActiveRef.current || Date.now() - tooltipLastHiddenRef.current < 600
    if (instant) {
      tooltipActiveRef.current = true
      onEnter(bill, { clientX: sidebarCursorRef.current.x, clientY: sidebarCursorRef.current.y })
    } else {
      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current)
      hoverTimerRef.current = setTimeout(() => {
        tooltipActiveRef.current = true
        onEnter(bill, { clientX: sidebarCursorRef.current.x, clientY: sidebarCursorRef.current.y })
      }, 800)
    }
  }

  function handleBillTitleMove(bill: TooltipBill, e: React.MouseEvent<HTMLElement>) {
    sidebarCursorRef.current = { x: e.clientX, y: e.clientY }
    onMove(bill, e)
  }

  function handleBillTitleLeave() {
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current)
    if (tooltipActiveRef.current) {
      tooltipLastHiddenRef.current = Date.now()
      tooltipActiveRef.current = false
    }
    onLeave()
  }

  return (
    // The drawer wrapper holds the <aside> and its edge tab. On desktop it is
    // display: contents (no box, tab hidden), so the <aside> stays a flex item
    // of the app row. On mobile it is the fixed, sliding drawer: the <aside>
    // scrolls inside it (overflow-y: auto, which would clip the tab), and the
    // tab hangs off the wrapper's right edge. The focus trap's containerRef is
    // the wrapper, so the tab, now the drawer's only close button, is in the trap.
    <div
      ref={containerRef as React.RefObject<HTMLDivElement | null> | undefined}
      className={`sidebar-drawer${isOpen ? ' drawer-open' : ''}`}
    >
    {/* Mobile only (display: none on desktop, in mobile.css). Closed, the
        drawer is off-screen and this tab sits over the top bar's left slot as
        the hamburger; open, it slides out on the drawer's edge as the close
        button, well clear of the notifications bell. It comes before the
        <aside> in the DOM so it is first in the tab order: closed, the
        off-screen sidebar's links are still focusable. */}
    <button
      type="button"
      className="sidebar-drawer-tab"
      onClick={isOpen ? onClose : onOpen}
      aria-label={isOpen ? 'Close menu' : 'Open menu'}
      aria-expanded={isOpen}
      aria-controls={SIDEBAR_ID}
    >
      {isOpen ? <CloseIcon /> : (
        <>
          <span className="sidebar-drawer-tab-bar" />
          <span className="sidebar-drawer-tab-bar" />
          <span className="sidebar-drawer-tab-bar" />
        </>
      )}
    </button>
    <aside
      id={SIDEBAR_ID}
      className="sidebar"
      style={{
        position: 'relative',
        width: sidebarWidth,
        height: '100%',
        background: color.white,
        borderRight: `1px solid ${color.borderDefault}`,
        boxShadow: shadow.sidebar,
        display: 'flex',
        flexDirection: 'column',
        flexShrink: 0,
      }}
    >
      {/* Screen-reader-only status region announcing optimistic vote/priority
          saves (and rollbacks on failure). Rendered unconditionally — not
          mounted only while a save is in flight — so assistive tech has
          already registered the node before its text changes, which is what
          makes aria-live announcements fire reliably.
          Portaled to document.body — a sibling of #root, same as PopPanel —
          rather than left in-tree under this <aside>. Priority changes are
          made through a Picker/PopPanel, and useFocusTrap sets
          inert + aria-hidden="true" on #root for as long as that overlay is
          open; a live region living inside #root would have its updates
          swallowed by assistive tech during that window. Portaling keeps it
          reachable regardless of what's open. */}
      {createPortal(
        <div aria-live="polite" style={SR_ONLY}>{liveMessage}</div>,
        document.body,
      )}

      {/* Drag-to-resize handle */}
      <div
        onPointerDown={startResize}
        style={{
          position: 'absolute',
          top: 0,
          right: 0,
          bottom: 0,
          width: 12,
          cursor: 'col-resize',
          zIndex: 10,
          touchAction: 'none',
        }}
      />

      {/* Pinned top: brand + nav (does not scroll) */}
      <div style={{ flexShrink: 0 }}>
      {/* marginRight -1 + position: relative paint the strip over the aside's
          1px light right border, which otherwise runs down beside the navy as
          a pale seam (and, on mobile, between the strip and the edge tab). */}
      <div className="sidebar-brand" style={{ position: 'relative', marginRight: -1, background: color.brandNavy, padding: '16px 20px' }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            {/* The lockup navigates home, per the near-universal convention. onClose
                is explicit rather than left to the close-on-route-change effect,
                which never fires when we're already on "/". Wrapped here rather
                than inside Wordmark: the shared component also renders on the
                login pages, where linking into an authed route would be wrong. */}
            <Link
              to="/"
              onClick={onClose}
              aria-label={`${PRODUCT_NAME} home`}
              style={{ display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }}
            >
              <Wordmark dark size={fontSize.xxxl} />
            </Link>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {/* Every notification is about a comment, so no bell while discussion is off (#1172). */}
            {discussionOn && <button
              ref={bellRef}
              onClick={() => { if (showNotifications) notifPanelRef.current?.close(); else setShowNotifications(true) }}
              aria-label={unreadCount > 0 ? `${unreadCount} unread mention${unreadCount !== 1 ? 's' : ''}` : 'Notifications'}
              style={{ position: 'relative', background: 'none', border: 'none', cursor: 'pointer', padding: 2, color: 'rgba(255,255,255,0.8)', display: 'flex', alignItems: 'center' }}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                <path d="M12 22c1.1 0 2-.9 2-2h-4c0 1.1.9 2 2 2zm6-6v-5c0-3.07-1.64-5.64-4.5-6.32V4c0-.83-.67-1.5-1.5-1.5s-1.5.67-1.5 1.5v.68C7.63 5.36 6 7.92 6 11v5l-2 2v1h16v-1l-2-2z"/>
              </svg>
              {unreadCount > 0 && (
                <span style={{
                  position: 'absolute',
                  top: -3,
                  right: -3,
                  background: color.textErrorRed,
                  color: color.textOnFill,
                  fontSize: fontSize.xs,
                  fontWeight: fontWeight.bold,
                  borderRadius: radius.pill,
                  minWidth: 14,
                  height: 14,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: '0 3px',
                  lineHeight: 1,
                }}>
                  {unreadCount > 99 ? '99+' : unreadCount}
                </span>
              )}
            </button>}
          </div>
        </div>
        {config?.associationName && (
          <div style={{ fontSize: fontSize.sm, color: color.textOnBrandMuted, marginTop: 5, lineHeight: 1.3 }}>
            {config.associationName}
          </div>
        )}
      </div>

      {/* Nav links */}
      <nav style={{ marginTop: 8 }}>
        <NavLink
          to="/"
          end
          onClick={(e) => {
            // ⌘/Ctrl/Shift/middle-click → let the NavLink's <a href> open natively
            // in a new tab/window. Plain click → NavLink navigates and the route
            // loader fetches; just close the mobile sidebar.
            if (isModifiedClick(e)) return
            onClose()
          }}
          onMouseEnter={() => setNavHover('feed')}
          onMouseLeave={() => setNavHover(null)}
          style={({ isActive }) => ({
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '7px 10px',
            fontSize: fontSize.base,
            fontWeight: fontWeight.medium,
            color: isActive ? color.billBadgeNavy : color.textSlate,
            background: isActive || navHover === 'feed' ? color.bgAmberPriority : 'transparent',
            textDecoration: 'none',
            borderRadius: radius.md,
            margin: '1px 10px',
          })}
        >
          <span style={{ fontFamily: BRAND_FONT }}>Feed</span>
          {(hasUnread || visitHadUnread) && (
            <div style={{
              width: 8, height: 8, borderRadius: '50%',
              background: color.accentBlue, flexShrink: 0,
            }} />
          )}
        </NavLink>
        <NavLink
          to={billsTo}
          onClick={(e) => {
            if (isModifiedClick(e)) return
            onClose()
          }}
          onMouseEnter={() => setNavHover('bills')}
          onMouseLeave={() => setNavHover(null)}
          style={({ isActive }) => ({
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 6,
            padding: '7px 10px',
            fontSize: fontSize.base,
            fontWeight: fontWeight.medium,
            color: isActive ? color.billBadgeNavy : color.textSlate,
            background: isActive || navHover === 'bills' ? color.bgAmberPriority : 'transparent',
            textDecoration: 'none',
            borderRadius: radius.md,
            margin: '1px 10px',
          })}
        >
          {() => (
            <>
              <span style={{ fontFamily: BRAND_FONT }}>Bills</span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                {stats?.billCount != null && (() => {
                  // The HoverTooltip bubble is aria-hidden (a purely visual affordance) —
                  // this span is the interactive element itself, so its own aria-label
                  // must carry the same meaning for screen-reader/touch users who never
                  // trigger hover.
                  const billsMeaning = `${stats.billCount.toLocaleString()} bills available`
                  return (
                    <HoverTooltip text={billsMeaning} maxWidth={220}>
                      {/* Orange (melts into the active row) when you're on the unfiltered
                          /bills view; gray clickable pill otherwise. Click clears all filters. */}
                      <span
                        role="link"
                        tabIndex={0}
                        aria-label={billsMeaning}
                        onClick={(e) => { if (maybeOpenInNewTab(e, '/bills')) return; e.preventDefault(); e.stopPropagation(); onClose(); navigate('/bills') }}
                        onAuxClick={(e) => { maybeOpenInNewTab(e, '/bills') }}
                        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); onClose(); navigate('/bills') } }}
                        onMouseEnter={() => setBillsChipHover(true)}
                        onMouseLeave={() => setBillsChipHover(false)}
                        style={{ ...countBadge(billsChipHover || ((billsChips.allBills || navHover === 'bills') && !newChipHover), color.bgAmberPriority), cursor: 'pointer' }}
                      >
                        {stats.billCount.toLocaleString()} bills
                      </span>
                    </HoverTooltip>
                  )
                })()}
                {isAdmin && (stats?.newMatchesCount ?? 0) > 0 && (() => {
                  const newMeaning = `${stats!.newMatchesCount} keyword match${stats!.newMatchesCount === 1 ? '' : 'es'} awaiting a priority decision`
                  return (
                    <HoverTooltip text={newMeaning} maxWidth={220}>
                      <span
                        role="link"
                        tabIndex={0}
                        aria-label={newMeaning}
                        onClick={(e) => { if (maybeOpenInNewTab(e, NEW_MATCHES_PATH)) return; e.preventDefault(); e.stopPropagation(); onClose(); navigate(NEW_MATCHES_PATH) }}
                        onAuxClick={(e) => { maybeOpenInNewTab(e, NEW_MATCHES_PATH) }}
                        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); onClose(); navigate(NEW_MATCHES_PATH) } }}
                        onMouseEnter={() => setNewChipHover(true)}
                        onMouseLeave={() => setNewChipHover(false)}
                        // Orange when newMatches=1 is the only active filter; gray clickable pill otherwise.
                        style={{ ...countBadge(billsChips.newMatches || newChipHover, color.bgAmberPriority), cursor: 'pointer' }}
                      >
                        {stats!.newMatchesCount} new
                      </span>
                    </HoverTooltip>
                  )
                })()}
              </span>
            </>
          )}
        </NavLink>
        <NavLink
          to="/calendar"
          onClick={(e) => {
            if (isModifiedClick(e)) return
            onClose()
          }}
          onMouseEnter={() => setNavHover('calendar')}
          onMouseLeave={() => setNavHover(null)}
          style={({ isActive }) => ({
            display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6,
            padding: '7px 10px',
            fontSize: fontSize.base,
            fontWeight: fontWeight.medium,
            color: isActive ? color.billBadgeNavy : color.textSlate,
            background: isActive || navHover === 'calendar' ? color.bgAmberPriority : 'transparent',
            textDecoration: 'none',
            borderRadius: radius.md,
            margin: '1px 10px',
          })}
        >
          {({ isActive }) => (
            <>
              <span style={{ fontFamily: BRAND_FONT }}>Calendar</span>
              {calendarChipLabel(stats?.calendarUpcomingCount) && (
                <HoverTooltip
                  maxWidth={220}
                  text={(() => {
                    const n = stats?.calendarUpcomingCount ?? 0
                    const d = stats?.calendarUpcomingDays ?? 30
                    return `${n} upcoming event${n === 1 ? '' : 's'} in the next ${d} day${d === 1 ? '' : 's'}`
                  })()}
                >
                  <span style={countBadge(isActive || navHover === 'calendar')}>
                    {calendarChipLabel(stats?.calendarUpcomingCount)}
                  </span>
                </HoverTooltip>
              )}
            </>
          )}
        </NavLink>
      </nav>
      </div>

      {/* Scrollable widget region. Brand+nav above and the user section below
          stay pinned; if the widgets overflow, this region scrolls. Each
          widget's own resize handle controls how tall that widget is here. */}
      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', paddingBottom: 10 }}>

      {/* Priority bills box */}
      {sidebarData !== null && sidebarData.priorityBillCount > 0 && isModuleEnabled(config?.modules, 'waiting-for-vote') && (
        <div style={{ margin: '10px 10px 0', border: `1px solid ${color.borderDefault}`, borderRadius: radius.lg, overflow: 'hidden' }}>
          {/* Header row — the whole bar links to the prioritized-bills filter.
              Hovering the bar highlights it and the count chip; the unvoted chip
              is its own link and highlights only when hovered directly.
              The row itself is NOT interactive (no role/onClick) — only the
              title text is (role="link"). Its ::after (.sidebar-widget-header-link
              in mobile.css) is absolutely positioned over the whole row (the
              row is .sidebar-widget-header, position:relative) so the bar
              still navigates edge-to-edge on click, without nesting an
              interactive element inside another: the chips below sit on top
              of that overlay as independent siblings (position:relative +
              zIndex so they paint above it), not descendants of the title link. */}
          {(() => {
            const priorityFilter = billsListPath({ priority: ['high', 'medium', 'low'] })
            const headerActive = priorityHeaderHover && !unvotedChipHover
            const goToPriority = () => { onClose(); navigate(priorityFilter) }
            // The leftmost count chip sits above the title link's stretched
            // overlay so its own HoverTooltip can still receive hover — which
            // otherwise leaves a direct click on it doing nothing (the overlay
            // can't capture a click that lands on an element painted above
            // it). Rather than re-nesting it inside the header's role="link"
            // (invalid ARIA — the whole point of the un-nesting above), it's
            // its own real <button> with the same aria-label/onClick as the
            // header, reaching the same destination independently.
            const priorityMeaning = `${sidebarData.priorityBillCount} prioritized bill${sidebarData.priorityBillCount === 1 ? '' : 's'}`
            const unvotedMeaning = `${sidebarData.unvotedPriorityCount} prioritized bill${sidebarData.unvotedPriorityCount === 1 ? '' : 's'} waiting on your vote`
            return (
              <div
                className="sidebar-widget-header"
                onMouseEnter={() => setPriorityHeaderHover(true)}
                onMouseLeave={() => setPriorityHeaderHover(false)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 6,
                  padding: '8px 10px',
                  cursor: 'pointer',
                  background: headerActive ? color.bgAmberPriority : color.white,
                  borderBottom: sidebarData.priorityBills.length > 0 ? `1px solid ${color.borderDefault}` : 'none',
                }}
              >
                <span
                  role="link"
                  tabIndex={0}
                  aria-label={priorityMeaning}
                  className="sidebar-widget-header-link"
                  onClick={(e) => { if (maybeOpenInNewTab(e, priorityFilter)) return; goToPriority() }}
                  onAuxClick={(e) => { maybeOpenInNewTab(e, priorityFilter) }}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); goToPriority() } }}
                  style={{ fontSize: fontSize.sm, fontWeight: fontWeight.bold, color: color.billBadgeNavy, cursor: 'pointer' }}
                >
                  Prioritized bills
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4, position: 'relative', zIndex: 1 }}>
                  {/* Leftmost chip: its own orange highlight on hover, and
                      persistently when the current view is exactly the
                      prioritized filter — same treatment as the nav "N
                      bills"/"N new" chips (see prioritizedChipSelection).
                      A real <button> (not a plain span) so it stays clickable
                      on its own — see the priorityMeaning comment above.
                      This tooltip lives inside the sidebar's scrollable widget
                      region, whose overflow would clip an inline bubble;
                      HoverTooltip portals by default, which escapes it. */}
                  <HoverTooltip text={priorityMeaning} maxWidth={220}>
                    <button
                      type="button"
                      aria-label={priorityMeaning}
                      onClick={(e) => { if (maybeOpenInNewTab(e, priorityFilter)) return; goToPriority() }}
                      onAuxClick={(e) => { maybeOpenInNewTab(e, priorityFilter) }}
                      onMouseEnter={() => setPriorityChipHover(true)}
                      onMouseLeave={() => setPriorityChipHover(false)}
                      // Orange when the current view is exactly the prioritized
                      // filter (persistent), or the chip itself is hovered —
                      // same treatment as the nav "N bills"/"N new" chips.
                      style={{ ...countBadge(priorityChipHover || headerActive || (prioritizedChips.priority && !unvotedChipHover), color.bgAmberPriority), border: 'none', cursor: 'pointer', fontFamily: 'inherit' }}
                    >
                      {sidebarData.priorityBillCount}
                    </button>
                  </HoverTooltip>
                  {canVoteHere && sidebarData.unvotedPriorityCount > 0 && (
                    // Same overflow-clipping concern as the chip above — this
                    // one was the reported regression (bubble clipped by the
                    // sidebar's right edge, being the rightmost chip).
                    <HoverTooltip text={unvotedMeaning} maxWidth={220}>
                      <Link
                        to={billsListPath({ priority: ['high', 'medium', 'low'], unvoted: true })}
                        aria-label={unvotedMeaning}
                        onClick={() => onClose()}
                        onMouseEnter={() => setUnvotedChipHover(true)}
                        onMouseLeave={() => setUnvotedChipHover(false)}
                        // Orange when the current view is exactly the prioritized+unvoted
                        // filter (persistent), or hovered on its own.
                        style={{ ...countBadge(prioritizedChips.unvoted || unvotedChipHover, color.bgAmberPriority), textDecoration: 'none' }}
                      >
                        {sidebarData.unvotedPriorityCount} unvoted
                      </Link>
                    </HoverTooltip>
                  )}
                </div>
              </div>
            )
          })()}

          {/* All priority bills list */}
          {sidebarData.priorityBills.length > 0 && (() => {
            const priorityOrder = { high: 0, medium: 1, low: 2 }
            const sorted = [...sidebarData.priorityBills].sort((a, b) => {
              const aVoted = a.myVote !== null ? 1 : 0
              const bVoted = b.myVote !== null ? 1 : 0
              if (aVoted !== bVoted) return aVoted - bVoted
              const ap = priorityOrder[a.priority] ?? 3
              const bp = priorityOrder[b.priority] ?? 3
              if (ap !== bp) return ap - bp
              return a.billNumber.localeCompare(b.billNumber)
            })
            return (
              <>
                <div ref={priorityScrollRef} style={{ maxHeight: priorityListMaxHeight, overflowY: 'auto' }}>
                  {/* Scroll shadow contained to the list's content width (clears the scrollbar) */}
                  <div style={{ position: 'sticky', top: 0, height: 0, zIndex: 1 }}>
                    <PinnedShadow visible={priorityScrolled} fade={false} />
                  </div>
                  {sorted.map(bill => {
                    const voted = bill.myVote !== null
                    return (
                      <div key={bill.id} style={{ padding: '6px 10px 8px', borderTop: `1px solid ${color.surfaceMuted}`, opacity: canVoteHere && voted ? 0.45 : 1 }}>
                        {/* Badge line + title. The priority control must not be
                            a descendant of the bill Link — a click on it would
                            navigate — and until now it bought that by sitting
                            outside the Link at `position:absolute; top:6`, a
                            fixed pixel offset that top-aligned it to the badge
                            line rather than centering it on the badge. The two
                            chips are different heights (a <select> and a span),
                            so they never shared a centre line.
                            They are flex siblings on one `alignItems:'center'`
                            line now, which IS the alignment, and the Link keeps
                            the whole block clickable through a stretched
                            ::after overlay (.sidebar-priority-bill-link, the
                            same pattern the widget headers above use). The
                            overlay is scoped to this wrapper, not the whole
                            row, so it can never swallow the vote buttons below;
                            the control gets position:relative + zIndex so it
                            paints above the overlay and stays operable. That
                            zIndex is load-bearing, not tidiness: the overlay is
                            positioned and the control's line is not, so without
                            it the overlay paints over the select and swallows
                            every click on it. */}
                        <div className="sidebar-priority-bill">
                          <div style={{ marginBottom: 4, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            {/* No visible DraftChip here: this line already
                                carries the priority control beside the badge,
                                and a second chip on it makes a cramped row
                                worse. The dashed badge is the visual half of
                                the signal and `draftSrLabel` is the text half,
                                folded into the badge's own accessible name —
                                the same pairing HearingRow, BillPicker's pills
                                and EventLines use. The dashed border alone is
                                decoration to a screen reader, so it can never
                                be the only cue. */}
                            <BillBadge mini billNumber={bill.billNumber} state={bill.state} isDraft={bill.isDraft} draftSrLabel />
                            {/* `display: flex` is load-bearing, not decoration:
                                both controls render an inline-level box, so a
                                block wrapper adds the line box's strut (21px
                                around an 18px chip) and drops the chip 1.5px
                                below the badge's centre — the residue of the
                                same bug. A flex container has no line box.
                                (This wrapper has no class and no stylesheet
                                rule, so an inline `display` here overrides
                                nothing — unlike the marker in DraftChip.tsx.) */}
                            <div style={{ display: 'flex', marginLeft: 'auto', flexShrink: 0, position: 'relative', zIndex: 1 }}>
                              {isAdmin
                                ? <CompactPrioritySelect billId={bill.id} current={bill.priority} onChange={(p) => handleSidebarPriorityChange(bill.id, p)} mini errorAlign="right" endedSession={endedSessionLabel(bill)} />
                                : <PriorityChip priority={bill.priority} mini />
                              }
                            </div>
                          </div>
                          {/* The anchor wraps only the title, but its click
                              target (the ::after overlay) covers the badge too,
                              and it used to wrap the badge as well — so without
                              this label, tabbing here would announce the title
                              alone and lose both the bill number and the draft
                              status the badge carries. aria-label REPLACES the
                              computed name, so the badge's own `draftSrLabel`
                              span cannot double up: it is a DOM sibling of this
                              anchor, not a descendant, and the ::after has
                              `content: ''`, so neither contributes here. The
                              state prefix is gated the same way the badge gates
                              it, so the name matches what is on screen. */}
                          <Link
                            className="sidebar-priority-bill-link"
                            aria-label={`${multiState && bill.state ? `${bill.state} ` : ''}${bill.billNumber}${bill.isDraft ? ', draft' : ''}, ${billDisplayTitle(bill)}`}
                            to={billUrl({ id: bill.id, state: bill.state, sessionSlug: bill.sessionSlug, billNumber: bill.billNumber })}
                            onClick={() => onClose()}
                            style={{ display: 'block', textDecoration: 'none' }}
                            onMouseEnter={(e) => handleBillTitleEnter({ ...bill, state: multiState ? bill.state : undefined }, e)}
                            onMouseMove={(e) => handleBillTitleMove({ ...bill, state: multiState ? bill.state : undefined }, e)}
                            onMouseLeave={handleBillTitleLeave}
                          >
                            <span style={{ fontSize: fontSize.xs, fontWeight: fontWeight.bold, color: color.tooltipBg, fontFamily: "'Source Serif 4', serif", lineHeight: 1.4, display: 'block' }}>
                              {billDisplayTitle(bill)}
                            </span>
                          </Link>
                        </div>
                        {canVoteHere && <div style={{ display: 'flex', gap: 4, marginTop: 5 }}>
                          <VoteButton label="Support" pos="support" current={bill.myVote} onClick={() => handleSidebarVote(bill.id, 'support')} />
                          <VoteButton label="Neutral" pos="neutral" current={bill.myVote} onClick={() => handleSidebarVote(bill.id, 'neutral')} />
                          <VoteButton label="Oppose" pos="oppose" current={bill.myVote} onClick={() => handleSidebarVote(bill.id, 'oppose')} />
                        </div>}
                      </div>
                    )
                  })}
                </div>
                {(priorityListHasOverflow || priorityListHasResized) && <ResizeHandle onPointerDown={handlePriorityListResize} />}
              </>
            )
          })()}
        </div>
      )}

      {/* Upcoming hearings widget */}
      {sidebarData !== null && sidebarData.upcomingHearings.length > 0 && isModuleEnabled(config?.modules, 'upcoming-hearings') && (() => {
        const totalHearings = sidebarData.upcomingHearings.length
        const hearingsDays = sidebarData.upcomingHearingsDays ?? 30
        // The count chip here has no HoverTooltip of its own, but the row's
        // detail ("...in the next N days") previously lived only in a `title`
        // attribute — a native tooltip that doesn't reveal on keyboard focus.
        // aria-label carries the same detail as the row's own accessible name;
        // the header's own `title` was dropped as a redundant name+description.
        const hearingsMeaning = `${totalHearings} upcoming hearing${totalHearings === 1 ? '' : 's'} for prioritized bills in the next ${hearingsDays} day${hearingsDays === 1 ? '' : 's'}`
        return (
          <div style={{ margin: '10px 10px 0', border: `1px solid ${color.borderDefault}`, borderRadius: radius.lg, overflow: 'hidden' }}>
            {/* Header row — the whole bar links to the calendar; hovering
                highlights the bar and the count chip. Same structure as the
                prioritized-bills header above: the row itself isn't
                interactive, only the title (role="link") is, and its
                stretched ::after overlay (mobile.css) keeps the whole bar
                clickable without nesting the count chip inside the link. */}
            <div
              className="sidebar-widget-header"
              onMouseEnter={() => setHearingsHeaderHover(true)}
              onMouseLeave={() => setHearingsHeaderHover(false)}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 6,
                padding: '8px 10px',
                cursor: 'pointer',
                background: hearingsHeaderHover ? color.bgAmberPriority : color.white,
                borderBottom: `1px solid ${color.borderDefault}`,
              }}
            >
              <span
                role="link"
                tabIndex={0}
                aria-label={hearingsMeaning}
                className="sidebar-widget-header-link"
                onClick={(e) => { if (maybeOpenInNewTab(e, '/calendar')) return; onClose(); navigate('/calendar') }}
                onAuxClick={(e) => { maybeOpenInNewTab(e, '/calendar') }}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClose(); navigate('/calendar') } }}
                style={{ fontSize: fontSize.sm, fontWeight: fontWeight.bold, color: color.billBadgeNavy, cursor: 'pointer' }}
              >
                Upcoming hearings
              </span>
              {/* Only chip — melts into the orange header on hover. Unlike the
                  prioritized-bills chip above, this one has no HoverTooltip of
                  its own to protect, so it's deliberately left UNDER the
                  title link's stretched overlay (no position/zIndex override)
                  — clicking it still navigates to /calendar via the overlay,
                  same as the rest of the row, instead of becoming a needless
                  dead zone. */}
              <span style={countBadge(hearingsHeaderHover)}>
                {totalHearings}
              </span>
            </div>

            <div ref={hearingsScrollRef} style={{ maxHeight: hearingsListMaxHeight, overflowY: 'auto' }}>
              {/* Scroll shadow contained to the list's content width (clears the scrollbar) */}
              <div style={{ position: 'sticky', top: 0, height: 0, zIndex: 1 }}>
                <PinnedShadow visible={hearingsScrolled} fade={false} />
              </div>
              {sidebarData.upcomingHearings.map((h, idx) => (
                <HearingRow
                  key={h.hearingKey}
                  hearing={h}
                  isFirst={idx === 0}
                  onClose={onClose}
                />
              ))}
            </div>

            {(hearingsListHasOverflow || hearingsListHasResized) && <ResizeHandle onPointerDown={handleHearingsListResize} />}
          </div>
        )
      })()}

      </div>{/* end scrollable widget region */}

      {/* Pinned: Customize widgets link (admin only, above user section, does not scroll).
          Quiet gray text link, matching the "N members" / Feedback / Log out utility links. */}
      {showCustomizeControl(user?.role) && (
        <button
          ref={customizeBtnRef}
          type="button"
          onClick={() => {
            if (showCustomize) { customizePanelRef.current?.close(); return }
            setCustomizeRect(customizeBtnRef.current?.getBoundingClientRect() ?? null)
            setShowCustomize(true)
          }}
          style={{
            display: 'block', textAlign: 'left',
            margin: '0 10px 8px', padding: '2px 10px',
            fontSize: fontSize.sm, fontWeight: fontWeight.normal, color: color.textSecondary,
            background: 'none', border: 'none', cursor: 'pointer',
          }}
        >
          Customize widgets
        </button>
      )}
      <SidebarLinks
        links={config?.sidebarLinks ?? []}
        editable={showCustomizeControl(user?.role) && !demoMode}
        onSaved={() => fetchConfig().catch(() => {})}
      />

      {showCustomize && (
        <CustomizeSidebar
          ref={customizePanelRef}
          triggerRef={customizeBtnRef}
          modules={config?.modules ?? {}}
          onSaved={() => { void fetchConfig().catch(() => {}); forceRefreshStats(); forceRefreshSidebarData() }}
          onClose={() => setShowCustomize(false)}
          positionStyle={{
            position: 'fixed',
            left: customizeRect ? customizeRect.left : 8,
            bottom: customizeRect ? window.innerHeight - customizeRect.top + 6 : 70,
            width: 300, maxHeight: 'min(70vh, 480px)',
            // `visible` (not `hidden`) so the hearings scope dropdown can open
            // past the popover's edge instead of being clipped inside it.
            display: 'flex', flexDirection: 'column', overflow: 'visible',
          }}
        />
      )}

      {/* Pinned bottom: user section (does not scroll) */}
      <div style={{ flexShrink: 0, borderTop: `1px solid ${color.borderDefault}`, padding: '10px 8px' }}>
        {user && !user.isSuperadmin && !user.profilePromptDismissed && !config?.demoLocked && (!user.name?.trim() || !user.title?.trim()) && (
          <ProfilePrompt missingName={!user.name?.trim()} missingTitle={!user.title?.trim()} />
        )}
        <UserCard user={user ? { name: user.name, email: user.email, title: user.title ?? undefined } : null} isActive={isOnAccount} />
        <div ref={membersButtonRef} style={{ position: 'relative', padding: '6px 4px 2px 12px' }}>
          <button
            onClick={handleMembersClick}
            style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: fontSize.sm, color: color.textSecondary, padding: 0 }}
          >
            {stats?.memberCount ?? '—'} member{stats?.memberCount !== 1 ? 's' : ''}
          </button>
          {showMembersPopup && members !== null && (
            <MembersPopup
              members={members}
              currentUserId={user?.id}
              rolesLabel={orgRolesLabel(config?.orgNoun ?? DEFAULT_ORG_NOUN)}
              triggerRef={membersButtonRef}
              onClose={() => setShowMembersPopup(false)}
            />
          )}
        </div>
        <div style={{ display: 'flex', gap: 16, padding: '2px 4px 2px 12px' }}>
          {/* Hidden entirely in demo mode (not merely disabled) — POST /feedback
              has no read-only value to a demo visitor, and the server refuses
              it unconditionally, so there's nothing to explain by disabling it. */}
          {!demoMode && (
            <button
              onClick={() => setShowFeedback(true)}
              style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: fontSize.sm, color: color.textSecondary, padding: 0 }}
            >
              Feedback…
            </button>
          )}
          <button
            onClick={config?.demoLocked ? undefined : handleLogout}
            disabled={config?.demoLocked}
            style={{ background: 'none', border: 'none', cursor: config?.demoLocked ? 'not-allowed' : 'pointer', fontSize: fontSize.sm, color: config?.demoLocked ? color.borderStrong : color.textSecondary, padding: 0 }}
          >
            Log out
          </button>
        </div>
      </div>

      {showFeedback && <FeedbackModal onClose={() => setShowFeedback(false)} />}
      {tooltip}
      {showNotifications && (
        <NotificationsSlideOver
          ref={notifPanelRef}
          triggerRef={bellRef}
          onClose={() => setShowNotifications(false)}
        />
      )}

      {/* Operator branding + data attribution (pinned) */}
      <OperatorBranding />
    </aside>
    </div>
  )
}
