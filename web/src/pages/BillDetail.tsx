import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useState, useRef } from 'react'
import { useParams, Link, useNavigate, useNavigation, useLocation, useLoaderData, redirect, type LoaderFunctionArgs } from 'react-router-dom'
import { apiFetch, ApiError } from '../lib/api'
import { noteOwnWrite } from '../lib/facetsFreshness'
import { fetchDraftDeletePreview, GAINED_ENGAGEMENT, hasEngagement, singleDraftDeleteConfirm } from '../lib/draftDeleteConfirm'
import { apiFetchForLoader } from '../lib/loaderFetch'
import { groupByHand } from '../lib/groupByHand'
import { useAuth } from '../hooks/useAuth'
import { MarkdownSummary } from '../components/MarkdownSummary'
import { BillBadge } from '../components/BillBadge'
import { CompanionBadge, companionSentence } from '../components/CompanionBadge'
import { DraftChip } from '../components/DraftChip'
import { PositionBadge } from '../components/PositionBadge'
import { PriorityBadge } from '../components/PriorityBadge'
import { CompactPrioritySelect } from '../components/CompactPrioritySelect'
import { endedSessionLabel, isPastBill } from '../lib/endedSession'
import { DismissAnnouncement } from '../components/DismissAnnouncement'
import { NewMatchChip } from '../components/NewMatchChip'
import { isUntriagedNewMatch } from '../lib/newMatch'
import { CompactPositionSelect } from '../components/CompactPositionSelect'
import { StatusChip } from '../components/StatusChip'
import { decodeStatus } from '../lib/legislativeStatus'
import { getNoAnalysisMessage } from '../lib/billDetailCopy'
import { REGENERATE_PRESERVES_DESCRIPTION } from '../lib/billDetailCopy'
import { OverflowMenu, type OverflowMenuRow } from '../components/ui/OverflowMenu'
import { orgPositionLabel, orgRelevanceLabel, titleCase as upperFirst, DEFAULT_ORG_NOUN } from '../lib/orgNoun'
import { groupSharedThings } from '../lib/groupShares'
import { RelevanceChip } from '../components/RelevanceChip'
import { SessionChip } from '../components/SessionChip'
import { SentimentBars } from '../components/SentimentBars'
import { LegislativeHistory, syntheticLatestAction, groupActionRowCount } from '../components/LegislativeHistory'
import { CommitteeLine, type CommitteeRef, type ReferralRef } from '../components/CommitteeLine'
import { TabularRow, badgeColumnWidth } from '../components/TabularRow'
import { BillTextPanel, type DocumentRequest, type PassageRequest } from '../components/BillTextPanel'
import { findHashDocument, linkableClaims, parseTextHash, passageHash, type ClaimSourcesDetail } from '../lib/claimLinks'
import { BillTextChip } from '../components/BillTextChip'
import { PersonalNote } from '../components/PersonalNote'
import { InfoTooltip } from '../components/InfoTooltip'
import { ReactionPicker } from '../components/ReactionPicker'
import { Picker, type PickerOption } from '../components/Picker'
import { pickerFieldTriggerStyle, PickerFieldCaret } from '../lib/pickerFieldStyle'
import { usePolling } from '../hooks/usePolling'
import { useSidebarRefresh } from '../context/SidebarRefreshContext'
import { usePageTitle } from '../hooks/usePageTitle'
import { useDelayedReset } from '../hooks/useDelayedReset'
import { color, radius, fontSize, fontWeight, shadow } from '../styles/tokens'
import { primaryButtonColors } from '../styles/primaryButton'
import { TAG_CHIP, TAG_CHIP_HOVERED } from '../lib/tagChipStyle'
import { CARD } from '../lib/cardStyle'
import { COUNT_BADGE, displayName, ROLE_CHIP, TOOLTIP_STYLE, sortRoles } from '../lib/chipStyles'
import { SECTION_LABEL, CHROME_TEXT, FORM_LABEL } from '../lib/textStyles'
import { HoverTooltip } from '../components/HoverTooltip'
import { SubjectsTrigger, SubjectsPanel } from '../components/SubjectsDisclosure'
import { ChangeHistoryTooltip, type ChangeRecord } from '../components/ChangeHistoryTooltip'
import { RichTextEditor, type RichTextEditorHandle } from '../components/RichTextEditor'
import { readablePdfDocIds, type BillQuoteSource } from '../lib/billQuoteMatch'
import { quotedTextOf } from '../lib/billQuote'
import { normalizeVersionNote } from '../lib/billText'
import { replyQuoteFor } from '../lib/replyQuote'
import { CommentAttachments } from '../components/CommentAttachments'
import type { AttachmentLimits, AttachmentSummary } from '../lib/attachments'
import { CommentContent } from '../components/CommentContent'
import { ReplyBacklinks } from '../components/ReplyBacklinks'
import { replyBacklinks } from '../lib/replyBacklinks'
import { CustomFieldsSection, type CustomFieldDef } from '../components/CustomFieldsSection'
import { useDemo } from '../context/DemoContext'
import { useNotifications } from '../context/NotificationsContext'
import { markNotificationsRead } from '../lib/demoReadState'
import { peekJustCreatedDraft, clearJustCreatedDraft } from '../lib/justCreatedDraft'
import { relativeTime, absoluteTime, displayNowIso } from '../lib/time'
import { COMMENT_STYLE } from '../../../shared/commentStyle'
import { billDisplayTitle } from '../../../shared/billTitle'
import { httpUrl } from '../../../shared/httpUrl'
import { getScrollContainer } from '../lib/scrollUtils'
import { billUrl } from '../lib/sessionSlug'
import { OtherSessionNotice, billChoicesFrom, type BillChoice } from '../components/BillChoices'
import { todayIso } from '../lib/calendarGrid'
import { safeDate, safeTime } from '../lib/dates'
import { ExternalLinkIcon } from '../components/ExternalLinkIcon'
import { BillNavArrow } from '../components/BillNavArrow'
import { isEditableTarget } from '../lib/isEditableTarget'
import { BillPicker, type BillOption } from '../components/BillPicker'
import { editableFieldBox } from '../lib/editableFieldStyle'
import { CollapsibleSection } from '../components/CollapsibleSection'
import { Fold, FoldToggle, useFold } from '../components/Fold'
import { ProviderExtrasList, ExtraMetaItem, ExtraDetailList, ExtraFlagItem, placeExtras } from '../components/ProviderExtras'
import type { BillExtras } from '../../../shared/providerExtras'
import { RELATIONSHIP_KINDS, RELATIONSHIP_KIND_LABELS, isRelationshipKind, type RelationshipKind } from '../../../shared/relationshipKinds'
import type { BillTagged, GroupAction, GroupActionSource, GroupBill, GroupBillLink, GroupBillTexts, GroupingEvent, GroupNote, GroupSupplements } from '../../../shared/companionGroups'
import { PartyBadge } from '../components/PartyBadge'
import type { FieldChangeEvent } from '../../../shared/teamFields'
import { GroupWithDialog } from '../components/GroupWithDialog'
import { splitConfirmText } from '../lib/splitConfirm'
import { placeThreadLines } from '../lib/groupingLine'
import { ThreadLineView } from '../components/ActivityLine'
import { ThreadRule } from '../components/ThreadRule'
import { threadItems } from '../lib/threadItems'
import { useConfig, useMultiState } from '../context/ConfigContext'
import { useDiscussionOn } from '../hooks/useDiscussionOn'
import { AnalysisBox, AnalysisProgressChip, DIMMED_WHILE_RUNNING } from '../components/AnalysisBox'
import { pollForAnalysis, analysisOutcomeMessage, regenerateOutcomeMessage, type AnalysisSnapshot } from '../lib/analysisPoll'
import { MissingRequiredReason, requiredName, useRequiredSubmit } from '../components/RequiredField'
import { useCommentsMute, CommentsMuteButton } from '../components/CommentsMuteToggle'
import { billsListPath } from '../../../shared/billFilter'
import { chamberLabel } from '../lib/chamberLabel'

function SponsorLink({ name, url, party, bold }: { name: string; url: string | null; party: string | null; bold?: boolean }) {
  // Only an http(s) URL becomes a link, whatever central or the instance API sent.
  const href = httpUrl(url)
  if (href) {
    return (
      <a href={href} target="_blank" rel="noreferrer" className="blue-link"
        style={{ whiteSpace: 'nowrap', fontWeight: bold ? 600 : undefined }}>
        {name}{party && <PartyBadge party={party} />}<ExternalLinkIcon />
      </a>
    )
  }
  return (
    <span style={{ whiteSpace: 'nowrap', fontWeight: bold ? 600 : undefined }}>
      {name}{party && <PartyBadge party={party} />}
    </span>
  )
}

// How many sponsor "chips" are clipped off the collapsed single line — i.e. those
// whose right edge falls past the row's right edge. Drives the "+N more" count.
// Pure and layout-agnostic (the caller supplies rects measured from the DOM) so it
// is unit-testable; sub-pixel overhang at the boundary is tolerated.
export function countClippedSponsors(itemRights: number[], boundaryRight: number): number {
  return itemRights.filter(right => right > boundaryRight + 0.5).length
}

// The bill-detail sponsors row. Collapsed, it clamps sponsors + co-sponsors to a
// single line and offers the shared "+N more" count-fold toggle, beside the names in
// the same row, *only when that line actually overflows* (measured, not gated on a
// co-sponsor count — so primary-heavy bills get one too). Expanded, the whole run
// wraps in place as one continuous inline flow with "Show less" after it: each name
// stays whole, and a label never dangles or splits at its hyphen.
function SponsorsRow({ sponsor, sponsorUrl, sponsorParty, coSponsors, flashed }: {
  sponsor: string | null
  sponsorUrl: string | null
  sponsorParty: string | null
  coSponsors: CoSponsor[]
  flashed: boolean
}) {
  const fold = useFold()
  const [hiddenCount, setHiddenCount] = useState(0)
  const flowRef = useRef<HTMLSpanElement>(null)

  const primaryCoSponsors = coSponsors.filter(s => s.primary)
  const regularCoSponsors = coSponsors.filter(s => !s.primary)
  const label = (primaryCoSponsors.length > 0 || regularCoSponsors.length > 0) ? 'Sponsors:' : 'Sponsor:'

  // While collapsed, keep the "+N more" count in sync with how many chips are
  // clipped, re-measuring as the column resizes. jsdom has neither layout nor a
  // ResizeObserver, so the guarded initial measure simply yields 0 there.
  useLayoutEffect(() => {
    if (fold.expanded) return
    const flow = flowRef.current
    if (!flow) return
    const measure = () => {
      const boundary = flow.getBoundingClientRect().right
      const rights = Array.from(flow.querySelectorAll<HTMLElement>('[data-sponsor-item]'))
        .map(el => el.getBoundingClientRect().right)
      setHiddenCount(countClippedSponsors(rights, boundary))
    }
    measure()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    ro?.observe(flow)
    return () => ro?.disconnect()
  }, [fold.expanded, sponsor, coSponsors])

  const labelStyle = { color: color.textMuted, whiteSpace: 'nowrap' as const }

  return (
    <div
      id="section-sponsors"
      style={{
        fontSize: fontSize.sm, color: color.textSecondary,
        minWidth: 0, marginBottom: 0,
        boxShadow: flashed ? `0 0 0 3px ${color.borderAmber}` : 'none',
        transition: 'box-shadow 0.6s ease', borderRadius: radius.sm,
      }}
    >
      {/* The clip box the fold animation resizes, from one line to the wrapped run. The
          toggle is inside it, so it rides the same motion as the names. */}
      <div {...fold.clipProps}>
        <div style={fold.expanded ? { display: 'block' } : { display: 'flex', alignItems: 'baseline', minWidth: 0 }}>
          <span
            ref={flowRef}
            data-sponsor-flow
            style={fold.expanded
              ? { display: 'inline', whiteSpace: 'normal' }
              : { display: 'block', flex: '1 1 auto', minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
          >
            {/* Primary group. The inter-group gap rides on its right edge so the
                "Co-sponsors:" label sits flush left whenever it wraps to a new line. */}
            <span style={regularCoSponsors.length > 0 ? { marginRight: 16 } : undefined}>
              <span style={labelStyle}>{label}&nbsp;</span>
              {sponsor && (
                <span data-sponsor-item>
                  <SponsorLink name={sponsor} url={sponsorUrl} party={sponsorParty} />
                </span>
              )}
              {primaryCoSponsors.map((s, i) => (
                <span key={`p-${i}`}>, <span data-sponsor-item><SponsorLink name={s.name} url={s.url} party={s.party ?? null} /></span></span>
              ))}
            </span>
            {regularCoSponsors.length > 0 && (
              <>
                {' '}
                <span style={labelStyle}>Co-sponsors:&nbsp;</span>
                {regularCoSponsors.map((s, i) => (
                  <span key={`r-${i}`}>{i > 0 ? ', ' : ''}<span data-sponsor-item><SponsorLink name={s.name} url={s.url} party={s.party ?? null} /></span></span>
                ))}
              </>
            )}
          </span>
          {(fold.open || hiddenCount > 0) && (
            <FoldToggle
              open={fold.open}
              count={hiddenCount}
              onToggle={fold.toggle}
              controls={fold.clipProps.id}
              // Beside the names, not under them: no gap above, a little off the last name.
              style={{ marginTop: 0, marginLeft: 6, flexShrink: 0 }}
            />
          )}
        </div>
      </div>
    </div>
  )
}

// Largest n in [0, len] for which `fits(n)` holds, assuming fits() is monotonic
// (true for every n below the threshold, false above it) — which holds here
// because adding characters can only ever make text taller, never shorter.
//
// Pure, and takes the predicate rather than doing its own measuring, so the
// binary search is unit-testable without a layout engine. Returns 0 when even
// the empty prefix does not fit, which callers treat as "don't truncate".
export function largestFittingPrefix(len: number, fits: (n: number) => boolean): number {
  if (fits(len)) return len
  let lo = 0
  let hi = len
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (fits(mid)) lo = mid
    else hi = mid - 1
  }
  return lo
}

// Number of lines the collapsed abstract shows, and the line-height it is laid
// out at. The line-height must be explicit: the measurement below turns it into
// a pixel budget, and a computed `normal` gives no number to multiply.
// About 450 characters at full width. Measured on the largest instance (December 2026):
// about 0.35% of titles run longer.
const TITLE_FOLD_LINES = 5
const ABSTRACT_MAX_LINES = 2
const ABSTRACT_LINE_HEIGHT = 1.45

// The bill's italic abstract. Collapsed it shows two lines, with the shared fold
// toggle sitting at the end of the last line and wrapping only when there is no
// room — the same inline behaviour as the sponsors row above it.
//
// That placement is why this measures a text length rather than using
// `-webkit-line-clamp`. A clamp cuts the box after N lines, and any inline
// content after the cut — the toggle — is cut with it. Reserving room for the
// toggle inside the clamped lines is not expressible in CSS, so the prefix that
// leaves room for it is found by measurement instead: binary-search the longest
// slice of text for which text + ellipsis + toggle still fits the line budget.
//
// Open state and the height animation come from useFold, around a clip box that
// holds the paragraph: it animates between the folded and open heights, and while
// folding the open text stays until the motion ends, as in every other fold.
//
// The hidden measurer is a sibling of the clip box with the same width and
// typography. React never renders children into the text span, so mutating its
// textContent here does not fight the reconciler; the visible copy is always
// rendered from state.
function AbstractText({ text }: { text: string }) {
  const fold = useFold()
  // null = not yet measured, or the whole abstract fits and needs no toggle.
  const [visibleLen, setVisibleLen] = useState<number | null>(null)
  const measureRef = useRef<HTMLSpanElement>(null)
  const measureTextRef = useRef<HTMLSpanElement>(null)
  const measureToggleRef = useRef<HTMLSpanElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const lastWidthRef = useRef(-1)

  useLayoutEffect(() => {
    if (fold.expanded) return
    const el = measureRef.current
    const textEl = measureTextRef.current
    const toggleEl = measureToggleRef.current
    const wrap = wrapRef.current
    if (!el || !textEl || !toggleEl || !wrap) return

    const measure = () => {
      const lineHeightPx = parseFloat(getComputedStyle(el).fontSize) * ABSTRACT_LINE_HEIGHT
      const budget = lineHeightPx * ABSTRACT_MAX_LINES
      // jsdom reports 0 for every box, so the full text trivially "fits" and no
      // toggle renders — same no-layout behaviour the sponsors row relies on.
      if (!(budget > 0)) { setVisibleLen(null); return }

      const setAndMeasure = (s: string) => { textEl.textContent = s; return el.scrollHeight }

      // Does the whole abstract fit on its own? Measured with the stand-in
      // hidden, because in that case no toggle renders and its width must not
      // count against the budget.
      toggleEl.style.display = 'none'
      const fitsWhole = setAndMeasure(text) <= budget + 1
      toggleEl.style.display = ''
      if (fitsWhole) { setVisibleLen(null); return }

      const fits = (n: number) => setAndMeasure(`${text.slice(0, n).trimEnd()}… `) <= budget + 1
      const n = largestFittingPrefix(text.length, fits)
      setVisibleLen(n > 0 && n < text.length ? n : null)
    }
    // Wrapped, so every exit of measure() leaves the hidden box empty: it is absolutely
    // positioned, and a leftover probe string would keep it tall and stretch the page.
    const measureAndClear = () => {
      try { measure() } finally { textEl.textContent = '' }
    }

    lastWidthRef.current = -1
    measureAndClear()

    // A prefix measured against the fallback font can be a word off once the web font
    // arrives, so measure again then. Absent in older browsers and jsdom.
    let cancelled = false
    void document.fonts?.ready?.then(() => { if (!cancelled) { lastWidthRef.current = -1; measureAndClear() } })

    if (typeof ResizeObserver === 'undefined') return () => { cancelled = true }
    // Observe the WRAPPER, never the measurer: measuring mutates the measurer's
    // text and so its height, which would retrigger the observer that triggered
    // the measurement — a feedback loop. The wrapper's width is also the only
    // input that can change the answer, so the width guard keeps a height-only
    // change (the visible copy growing when the toggle appears) from re-running
    // the search for no reason.
    const ro = new ResizeObserver(() => {
      const w = Math.round(wrap.getBoundingClientRect().width)
      if (w === lastWidthRef.current) return
      lastWidthRef.current = w
      measureAndClear()
    })
    ro.observe(wrap)
    return () => { cancelled = true; ro.disconnect() }
  }, [fold.expanded, text])

  const truncated = !fold.expanded && visibleLen !== null
  const shown = truncated ? `${text.slice(0, visibleLen!).trimEnd()}… ` : text
  const showToggle = truncated || fold.expanded

  const typography = {
    fontSize: fontSize.sm, fontStyle: 'italic' as const,
    fontFamily: "'Source Serif 4', serif", lineHeight: ABSTRACT_LINE_HEIGHT,
  }

  // ONE element for the real toggle and the measurer's stand-in, so the space
  // reserved for the toggle is the space it actually occupies. An earlier attempt
  // reserved a plain string instead, which was wrong twice over: a <button> does
  // not inherit font-family, so the real one rendered in the UA default sans while
  // the reserved text rendered in Source Serif italic; and the real one is an
  // atomic inline box that must wrap whole, while the reserved text could break at
  // its space. Both made the reservation too small, so the toggle landed on a third
  // line — the bug this was meant to fix. Rendering FoldToggle itself in both
  // places (chevron included) keeps the measurement following the control
  // automatically instead of having to be kept in agreement with it by hand.
  //
  // marginTop 0: the shared toggle sits a pixel under a block of text, but here it
  // is part of the last line.
  const toggleStyle = { marginTop: 0 }

  return (
    <div data-abstract-wrap ref={wrapRef} style={{ position: 'relative', margin: '0 0 10px' }}>
      {/* The clip box the fold animation resizes. Visible copy: one inline flow, so
          the toggle rides the end of the last line and wraps with it rather than
          claiming a line of its own. */}
      <div {...fold.clipProps}>
        <p style={{ ...typography, color: color.textMuted, margin: 0 }}>
          {shown}
          {showToggle && (
            <FoldToggle
              open={fold.open}
              onToggle={fold.toggle}
              controls={fold.clipProps.id}
              style={{ ...toggleStyle, marginLeft: fold.expanded ? 4 : 0 }}
            />
          )}
        </p>
      </div>
      {/* Hidden measurer — same width and typography as the copy above, and
          carrying the toggle itself so its width is part of the budget. Only the
          text span's textContent is mutated during measurement, and React renders
          no children into it, so this does not fight the reconciler. inert keeps
          the stand-in button out of the tab order and the accessibility tree. */}
      <span
        ref={measureRef}
        data-abstract-measurer
        aria-hidden="true"
        inert
        style={{
          ...typography, position: 'absolute', top: 0, left: 0, right: 0,
          visibility: 'hidden', pointerEvents: 'none', display: 'block',
        }}
      >
        <span ref={measureTextRef} data-abstract-measure-text />
        <span ref={measureToggleRef} data-abstract-measure-toggle>
          <FoldToggle open={false} onToggle={() => {}} style={{ ...toggleStyle, marginLeft: 0 }} />
        </span>
      </span>
    </div>
  )
}

// Effective date for a document/amendment row: the central-resolved date
// (real or recovered) falls back to the structured date, then nothing.
function effectiveItemDate(item: { date: string | null; dateResolved?: string | null }): string | null {
  return item.dateResolved ?? safeDate(item.date)
}

// Renders the date cell, marking a recovered (inferred) date with a tooltip.
function ItemDateText({ item }: { item: { date: string | null; dateResolved?: string | null; dateInferred?: boolean } }) {
  const d = effectiveItemDate(item)
  if (!d) return <>—</>
  if (item.dateInferred) {
    return (
      <HoverTooltip text="Date parsed from title" describe>{d}</HoverTooltip>
    )
  }
  return <>{d}</>
}

type Comment = {
  id: string
  /** The bill the comment was posted on: in a companion group, maybe a companion. Absent on one just posted here. */
  billId?: string
  billNumber?: string | null
  userId: string
  userName: string
  userTitle: string | null
  content: string
  createdAt: string
  reactions: { emoji: string; count: number; userReacted: boolean; reactors: { name: string; title: string | null }[] }[]
  /** Files attached to the comment (#465). Absent from a server that predates them. */
  attachments?: AttachmentSummary[]
}

type CoSponsor = { name: string; party: string | null; role?: string; district?: string; url: string | null; primary?: boolean }
type VoteSummaryEntry = { date: string; chamber: string; desc: string; yea: number; nay: number; nv: number; absent: number; passed: number; legislatorVotes?: { personId?: string; name: string; vote: string; url?: string | null; party?: string | null }[] }
// `kind` is what the bill's provider makes of the legislature's label (`type`). A central that predates kinds sends none.
type RelatedBill = { billId: number; billNumber: string; type: string; kind?: RelationshipKind; route: { id: string; billNumber: string; sessionSlug: string; state: string } | null }

/**
 * A panel's rows across a companion group (#1157): the page bill's own, then the companions', each with the number
 * of its bill. `billNumber` is null on a page in no group, where a row has no badge. The page's rows come first,
 * so a sort that keeps ties in order puts the page's bill first.
 */
function groupedRows<T>(own: T[] | undefined, pageBillNumber: string, group: GroupSupplements<unknown, unknown, unknown, unknown> | undefined, companions: BillTagged<T>[] | undefined): { row: T; billNumber: string | null; billId: string | null }[] {
  // `billNumber` is null off a grouped page (no badge column); `billId` is null for the page's own rows (an empty badge cell).
  const mine = (own ?? []).map(row => ({ row, billNumber: group ? pageBillNumber : null, billId: null as string | null }))
  return [...mine, ...(companions ?? []).map(row => ({ row: row as T, billNumber: row.billNumber, billId: row.billId as string | null }))]
}

type BillDetailData = {
  /** Whether the instance shows comments and member votes (#1172). Absent from an older API, which reads as on. */
  discussion?: boolean
  id: string
  externalId: string | null
  billNumber: string
  sessionSlug?: string | null
  /** Other bills older links to this URL may have meant (resolve routes only). */
  otherSessionMatches?: BillChoice[]
  title: string
  state: string
  status: string
  statusDate?: string | null
  session: string
  sessionId?: string | null
  yearStart?: number | null
  yearEnd?: number | null
  /** Whether the bill's session is current, for the priority warning (#1209). Null or absent: not known. */
  sessionCurrent?: boolean | null
  description?: string
  billType?: string | null
  body?: string | null
  currentBody?: string | null
  abstract?: string | null
  stateLink: string | null
  stateUrl?: string | null
  url?: string | null
  legiscanUrl?: string | null
  committee: CommitteeRef | null
  referrals?: ReferralRef[]
  tenantSummary: string | null
  tags: string[]
  relevanceScore: number | null
  priority: 'high' | 'medium' | 'low' | null
  textR2Key: string | null
  sponsor: string | null
  sponsorParty: string | null
  sponsorUrl: string | null
  coSponsors: CoSponsor[]
  lastAction: string | null
  lastActionDate: string | null
  history: { date: string; action: string; chamber: string; importance?: number; videoUrl?: string }[]
  voteSummary?: VoteSummaryEntry[]
  subjects: string[]
  relatedBillIds: RelatedBill[]
  texts: {
    docId: string
    type: string
    date: string
    mime: string
    stateLink: string | null
    altStateLink: string | null
  }[]
  calendar: {
    eventHash: string
    typeId: number
    type: string
    /** The entry's kind, from central: 'hearing', 'markup', 'meeting', or 'deadline'. */
    kind?: string | null
    date: string
    time: string | null
    location: string | null
    description: string | null
  }[]
  supplements: {
    supplementId: number
    typeId: number
    type: string
    date: string | null
    dateResolved: string | null
    dateInferred: boolean
    title: string | null
    description: string | null
    mime: string | null
    url: string | null
    stateLink: string | null
  }[]
  amendments: {
    amendmentId: number
    adopted: boolean
    chamber: string | null
    date: string | null
    dateResolved: string | null
    dateInferred: boolean
    title: string | null
    description: string | null
    mime: string | null
    url: string | null
    stateLink: string | null
  }[]
  /** Fields only the bill's provider publishes, labeled by central, for one generic panel. Null when there are none. */
  extras?: BillExtras | null
  customFieldValues: Record<string, { value: string; setBy: string | null; updatedAt: string }>
  matchType: 'keyword' | 'manual' | null
  /** Central's full message has been applied: the bill's data is here, tracked or not. Absent from an older server. */
  fullyIngested?: boolean
  newMatchAt?: string | null
  triagedAt?: string | null
  isDraft?: boolean
  draftText?: string | null
  createdAt: string
  updatedAt: string
  centralSyncedAt: string | null
  aiProcessedAt: string | null
  aiSkipReason: 'pdf_too_large' | null
  /**
   * The bill the analysis shown on this page comes from: this bill's own, or
   * on a companion group's page its lead's (or while the lead has none, a
   * tracked member's), with that bill's handle and analysis state. Regenerate re-analyzes and polls it (#563).
   * Absent from a server that predates them, when the bill's own fields apply.
   */
  analysisBillId?: string
  analysisBillExternalId?: string | null
  analysisBillNumber?: string
  analysisAiProcessedAt?: string | null
  analysisAiSkipReason?: 'pdf_too_large' | null
  analysisTextStatus?: 'not_checked' | 'no_texts' | 'available' | 'in_r2' | null
  /**
   * The group's lead, when Regenerate analyzes it instead of the bill above:
   * while the lead has no analysis and the page shows another member's. Null
   * or absent otherwise.
   */
  regenerateBill?: { id: string; externalId: string | null; billNumber: string; aiProcessedAt: string | null; aiSkipReason: string | null; textStatus: string | null } | null
  /**
   * The document the shown analysis read (#601), which on a companion's page is
   * the analyzed member's, with what names and opens it. `analysisLastAiText` is
   * null when none is recorded or it is no longer listed. Both are absent from a
   * server that predates them, when `lastAiTextDocId` and `texts` apply.
   */
  analysisLastAiTextDocId?: string | null
  analysisLastAiText?: { docId: string; type: string; date: string; mime: string; stateLink: string | null; altStateLink: string | null } | null
  /** Whether the instance shows claim links (#570). Absent from a server that predates the setting. */
  claimLinksEnabled?: boolean
  /**
   * The shown analysis's claim sources (#571), pinned to its bill's document,
   * which on a companion's page can be another member's. Null when there are
   * none to show, and absent from a server that predates them.
   */
  claimSources?: ClaimSourcesDetail | null
  lastAiTextDocId: string | null
  textStatus: 'not_checked' | 'no_texts' | 'available' | 'in_r2' | null
  myVote: 'support' | 'oppose' | 'neutral' | null
  myNote: string | null
  /** The member's private notes across the bill's companion group, this bill's first. */
  myNotes?: GroupNote[]
  /** Where the bill's companion group formed or split, for the lines in its comment thread. */
  groupingEvents?: GroupingEvent[]
  /** The changes to the team fields of its companion group, for the same thread. Absent from an older server. */
  fieldEvents?: FieldChangeEvent[]
  /** The bills in its companion group, this one first: just this one in no group. */
  groupBills?: GroupBillLink[]
  /**
   * Another bill with the same title, in the other chamber of the same session, that an admin can group this
   * one with (#521). Admins only, and null when there is none. Absent from an older server.
   */
  companionSuggestion?: GroupBillLink | null
  /** Every group bill's text versions, newest first, one entry per bill that has any (#712). Absent from a server that predates it. */
  groupTexts?: GroupBillTexts[]
  /** Every group bill's actions as one list, each tagged with its bill, newest first (#1156). Absent for a bill in no group and from a server that predates it. */
  groupActions?: GroupAction[]
  /** Each group bill's stored last action, for the Actions panel's summary-level notice (#1156). Sent with `groupActions`. */
  groupActionSources?: GroupActionSource[]
  /** The companions' amendments, hearings, documents, and roll calls, each tagged with its bill; the page bill's own stay in the fields above (#1157). Absent in no group and from a server that predates it. */
  groupSupplements?: GroupSupplements<BillDetailData['amendments'][number], BillDetailData['calendar'][number], BillDetailData['supplements'][number], VoteSummaryEntry>
  priorityMeta: { setByName: string; updatedAt: string } | null
  position: { position: string; setByName: string; updatedAt: string } | null
  voteCounts: { support: number; oppose: number; neutral: number; total: number }
  memberVotes?: { userName: string; userEmail: string; position: string; votedAt: string; roles: { id: string; name: string }[] }[]
  comments: Comment[]
  commentsTotal: number
  /** Whether the signed-in member muted this bill's comments. */
  commentsMuted: boolean
  /** Whether the member would get reply notifications here: they commented on the bill or its companion group. */
  commentsParticipant: boolean
}

/**
 * Route loader: fetch the bill before the page renders (RR7 data router). Replaces
 * the old prefetch-via-router-state + fetch-on-mount path. Normalizes legacy /
 * /bills/:id URLs to the canonical /STATE/SESSION/BILL form and surfaces the 409
 * ambiguous-legacy-bill case to BillDetailError.
 */
export async function billDetailLoader({ params, request }: LoaderFunctionArgs) {
  const { billId, state, sessionSlug, billNumber } = params
  const apiPath = billId
    ? `/bills/${billId}`
    : state
      ? `/bills/resolve/${state.toUpperCase()}/${sessionSlug}/${billNumber}`
      : `/bills/resolve/${sessionSlug}/${billNumber}`
  let bill: BillDetailData
  try {
    // apiFetchForLoader, not apiFetch: a 10s per-attempt deadline (with retry)
    // instead of hanging for the server's own timeout when the backend stalls.
    // `request.signal` bounds the retry loop — RR7 fires it when a loader run
    // never commits, which is exactly the run that would otherwise retry
    // forever behind an abandoned navigation. Only this call changes: the
    // in-component refetches below must stay on apiFetch, since the redirect
    // Response thrown here on a 401 is meaningful to the router and nothing else.
    bill = await apiFetchForLoader<BillDetailData>(apiPath, { signal: request.signal })
  } catch (err) {
    // apiFetchForLoader signals 401 by throwing redirect('/login'), a Response.
    // Anything already shaped as a Response is a router instruction — pass it
    // through rather than reclassifying it as a 500.
    if (err instanceof Response) throw err
    // More than one bill answers to this URL: hand BillDetailError the
    // candidates, as JSON so the router parses them into the error's data.
    if (err instanceof ApiError && err.status === 409) {
      throw new Response(JSON.stringify({ candidates: billChoicesFrom(err.body?.candidates) }), { status: 409, headers: { 'Content-Type': 'application/json' } })
    }
    if (err instanceof ApiError && err.status === 401) {
      throw redirect('/login')
    }
    // A 404 is an answer, not a failure: this URL names no bill. Without this
    // branch it fell into the generic 500 below alongside a dead backend, so the
    // two were reported identically — and both as "Failed to load bill."
    //
    // That is reachable from far outside this page. `not_found_handling =
    // "single-page-application"` serves index.html for any unmatched path, and
    // this route's three segments match almost anything, so a mistyped or dead
    // link anywhere in the app (`/api/calendar/ics` was a real one) arrived here
    // and told the reader a bill was broken — sending them to look for a bill
    // that was never involved.
    if (err instanceof ApiError && err.status === 404) {
      throw new Response('Not found', { status: 404 })
    }
    // Terms acceptance is outstanding. Rethrow the ApiError as-is rather than
    // flattening it into a 500: BillDetailError keys on `code` to show the
    // acceptance screen, and a Response would arrive with that code gone and
    // read as "Failed to load bill." to someone following a digest-email link.
    if (err instanceof ApiError && err.code === 'terms_not_accepted') throw err
    throw new Response('Failed to load bill.', { status: 500 })
  }
  // Normalize /bills/:id and legacy /:session/:billNumber to the canonical
  // /STATE/SESSION/BILL URL. The (billId || !state) guard means we never redirect
  // when already on the canonical route — so there is no redirect loop despite the
  // unencoded space in billUrl's output vs. the encoded request pathname.
  //
  // sessionSlug, not session: a draft's `session` is '', so deriving the slug
  // from it yields nothing and this collapses to /bills/:id — meaning a draft
  // opened by uuid (digest link, notification, prefetch) would never normalize
  // to /STATE/YEAR/D1. The API sends sessionSlug = the draft's year for exactly
  // this (api/src/routes/billsApi/detail.ts). A stateless draft still has no
  // canonical URL and correctly stays on /bills/:id.
  const canonical = billUrl({ state: bill.state, sessionSlug: bill.sessionSlug, session: bill.session, billNumber: bill.billNumber, id: bill.id })
  if ((billId || !state) && canonical !== new URL(request.url).pathname) {
    return redirect(canonical)
  }
  return bill
}

// Save/Cancel for the draft bill-number and State inline editors. Save greys
// out (the inline-edit Save's disabled colors) while the quiet gate blocks it.
function draftSaveStyle(disabled: boolean): React.CSSProperties {
  return {
    fontSize: fontSize.sm, fontWeight: fontWeight.medium, border: 'none', borderRadius: radius.md, padding: '4px 10px',
    ...primaryButtonColors(disabled),
    cursor: disabled ? 'not-allowed' : 'pointer',
  }
}
const DRAFT_CANCEL_STYLE: React.CSSProperties = { fontSize: fontSize.sm, color: color.textMuted, background: 'none', border: 'none', cursor: 'pointer', padding: '4px 6px' }

export function BillDetail() {
  const { billId, state: stateParam, sessionSlug: slugParam, billNumber: billNumberParam } = useParams<{ billId?: string; state?: string; sessionSlug?: string; billNumber?: string }>()
  const navigate = useNavigate()
  const navigation = useNavigation()
  const location = useLocation()
  const { user } = useAuth()
  const { demoLocked, demoMode, demoResetAt, settled: demoSettled } = useDemo()
  // billPaths/currentIndex are only present when arriving from the Bills list or
  // prev/next; deferred-nav entry points (Feed, sidebar, calendar, notifications)
  // pass prefetchedBill alone. Guard billPaths so a prefetched-only state can't
  // dereference `.length` on undefined.
  const navState = location.state as { billPaths?: string[]; currentIndex?: number; prefetchedBill?: BillDetailData } | null
  const prevPath = navState?.billPaths && navState.currentIndex != null && navState.currentIndex > 0 ? navState.billPaths[navState.currentIndex - 1] : null
  const nextPath = navState?.billPaths && navState.currentIndex != null && navState.currentIndex < navState.billPaths.length - 1 ? navState.billPaths[navState.currentIndex + 1] : null
  // The bill is loaded by billDetailLoader before this renders (RR7 data router),
  // so the first frame is already complete — no null-bill flash, no spinner. Named
  // `prefetchedBill` for continuity with the seeding/effect logic below, which was
  // already built around an always-present bill. (The bill arrives via the loader;
  // the old custom-nav prefetch that used to seed it through router state is gone.)
  const prefetchedBill = useLoaderData() as BillDetailData
  // Build the API path based on which route we're on
  const apiPath = billId
    ? `/bills/${billId}`
    : stateParam
      ? `/bills/resolve/${stateParam.toUpperCase()}/${slugParam}/${billNumberParam}`
      : `/bills/resolve/${slugParam}/${billNumberParam}`
  // Stable key for effects — changes when the target bill changes
  const billKey = billId ?? `${stateParam ?? ''}/${slugParam}/${billNumberParam}`
  // Seed all bill-derived state from the prefetched bill so the FIRST render is
  // already complete — no null-bill frame (which flashed "Bill not found.") and
  // no spinner. Mirrors applyBillData; the effect re-applies it as the source of truth.
  const [bill, setBill] = useState<BillDetailData | null>(prefetchedBill)
  const [triageDismissed, setTriageDismissed] = useState(false)
  const [dismissAnnouncement, setDismissAnnouncement] = useState('')
  const [loading, setLoading] = useState(() => prefetchedBill ? false : true)
  const [error, setError] = useState<string | null>(null)
  usePageTitle(bill ? `${bill.state} ${bill.billNumber} — ${billDisplayTitle(bill) || bill.abstract || ''}` : null)
  const [myVote, setMyVote] = useState<'support' | 'oppose' | 'neutral' | null>(prefetchedBill?.myVote ?? null)
  const [priority, setPriority] = useState<'high' | 'medium' | 'low' | null>(prefetchedBill?.priority ?? null)
  const [position, setPosition] = useState<string | null>(prefetchedBill?.position?.position ?? null)
  const [priorityMeta, setPriorityMeta] = useState<{ setByName: string; updatedAt: string } | null>(prefetchedBill?.priorityMeta ?? null)
  const [positionMeta, setPositionMeta] = useState<{ setByName: string; updatedAt: string } | null>(prefetchedBill?.position ? { setByName: prefetchedBill.position.setByName, updatedAt: prefetchedBill.position.updatedAt } : null)
  const [voteCounts, setVoteCounts] = useState(prefetchedBill?.voteCounts ?? { support: 0, oppose: 0, neutral: 0, total: 0 })
  const [comments, setComments] = useState<Comment[]>(prefetchedBill?.comments ?? [])
  const commentsMute = useCommentsMute({ billId: bill?.id ?? '', initialMuted: bill?.commentsMuted ?? false })
  // Mute shows to a participant, and to anyone already muted (so they can unmute),
  // while their "Replies on bills you've commented on" setting is on. With it off
  // they get no replies on any bill, so the control is hidden and any mute they
  // set earlier stays on file. The page's own just-posted comment counts without
  // a refetch. Reading the loaded `commentsMuted` rather than the live toggle
  // keeps the button in place after a non-participant unmutes.
  const canMuteComments = !!bill && !!user?.emailRepliesEnabled && (bill.commentsParticipant || bill.commentsMuted || commentsMute.muted || comments.some(c => c.userId === user?.id))
  // The lines of the bill's activity (where its companion group formed or split, and changes to its team
  // fields), placed among the comments by time, each change its own line.
  // Off when the operator turned comments and member votes off (#1172): no composer, mute, vote bars, or comments.
  const discussionOn = useDiscussionOn()
  // The bill's answer says whether discussion is on, so a tab open across a redeploy follows it without a reload.
  const { patchConfig } = useConfig()
  const discussionOnRef = useRef(discussionOn)
  useEffect(() => { discussionOnRef.current = discussionOn }, [discussionOn])
  const followDiscussionSetting = useCallback((data: { discussion?: boolean }) => {
    if (data.discussion === undefined || data.discussion === discussionOnRef.current) return
    discussionOnRef.current = data.discussion
    patchConfig?.({ discussion: data.discussion })
  }, [patchConfig])
  const shownComments = useMemo(() => (discussionOn ? comments : []), [discussionOn, comments])
  // Who replied to each comment, and which comments are loaded (so a quote of a deleted one says so) (#1345).
  const backlinks = useMemo(() => replyBacklinks(shownComments), [shownComments])
  const loadedComments = useMemo(() => new Map(shownComments.map(c => [c.id, { createdAt: c.createdAt }])), [shownComments])
  const thread = useMemo(() => placeThreadLines(shownComments, bill?.groupingEvents ?? [], bill?.fieldEvents ?? []), [shownComments, bill?.groupingEvents, bill?.fieldEvents])
  const hasActivity = thread.before.size > 0 || thread.after.length > 0
  const [openPickerFor, setOpenPickerFor] = useState<string | null>(null)
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null)
  const [config, setConfig] = useState<{ positionVocabulary: string[]; instanceDomains: Record<string, string>; orgNoun: string; attachments: AttachmentLimits | null } | null>(null)
  const commentAttachments = demoMode ? null : config?.attachments ?? null
  // How the thread's activity lines word the position, as the position card does, and mark a change made on a companion.
  const threadPositionLabel = orgPositionLabel(config?.orgNoun ?? DEFAULT_ORG_NOUN).toLowerCase()
  const renderChangeBill = (e: FieldChangeEvent) => bill && e.billId !== bill.id && e.billNumber
    ? <CompanionBadge billId={e.billId} billNumber={e.billNumber} groupBills={bill.groupBills} sentence={companionSentence('change', e.billNumber)} />
    : null
  const multiState = useMultiState()
  const [promoting, setPromoting] = useState(false)
  const [promoteError, setPromoteError] = useState<string | null>(null)
  const [pendingPromote, setPendingPromote] = useState(false)
  const [promoteOutcomeMsg, setPromoteOutcomeMsg] = useState<string | null>(null)
  const [regenerating, setRegenerating] = useState(false)
  const [regenerateError, setRegenerateError] = useState<string | null>(null)
  // What a run that ended without failing says: which other bill was
  // re-analyzed, or that the group changed under it. Not an error.
  const [regenerateNotice, setRegenerateNotice] = useState<string | null>(null)
  // The bill being re-analyzed when it isn't this page's own, to name on the chip.
  const [regenerateOtherBill, setRegenerateOtherBill] = useState<string | null>(null)
  // A run's outcome belongs to the page it ran on. Moving to another bill's
  // page (the normal way around a group) reuses this component, so without
  // this "Re-analyzed A190…" would sit on A190's own page.
  //
  // So is a run's progress. Each run takes a number, and moving to another bill
  // retires the current one: the page it was on is gone, so its chip and dimming
  // go too, and when it ends it touches nothing (a new run's chip included).
  // A layout effect, so the old outcome never paints on the new bill.
  const regenerateRun = useRef(0)
  const billIdForRegenerate = bill?.id
  useLayoutEffect(() => {
    regenerateRun.current++
    setRegenerating(false)
    setRegenerateError(null)
    setRegenerateNotice(null)
    setRegenerateOtherBill(null)
  }, [billIdForRegenerate])
  const [showAmendments, setShowAmendments] = useState(false)
  const [showDocuments, setShowDocuments] = useState(false)
  const [showExtras, setShowExtras] = useState(false)
  const [showActions, setShowActions] = useState(false)

  const [hoveredTag, setHoveredTag] = useState<string | null>(null)
  const [showBillText, setShowBillText] = useState(false)
  const [requestedDocId, setRequestedDocId] = useState<string | null>(null)
  // A claim's passage to show in the bill text panel (#571), a new key for each request.
  const [passage, setPassage] = useState<PassageRequest | null>(null)
  const passageKeyRef = useRef(0)
  const billIdForPassage = bill?.id
  // Another bill's document to open, for the "based on text" link on a companion's page (#601).
  const [docRequest, setDocRequest] = useState<DocumentRequest | null>(null)
  // The bill a request was made on. The panel mounts for the next bill before the
  // layout effect below clears these, and a request it sees on that first render
  // would open the previous bill's document there (#734), so a request counts
  // only on the bill it was made on.
  const [requestBillId, setRequestBillId] = useState<string | undefined>(undefined)
  useLayoutEffect(() => { setPassage(null); setDocRequest(null) }, [billIdForPassage])
  const shownPassage = requestBillId === billIdForPassage ? passage : null
  const shownDocRequest = requestBillId === billIdForPassage ? docRequest : null
  const [showHearings, setShowHearings] = useState(false)
  const [changeLog, setChangeLog] = useState<ChangeRecord[]>([])
  const [subjectsOpen, setSubjectsOpen] = useState(false)
  // Prev/next bill nav is "pending" while the data router runs the next bill's
  // loader — disable the arrows until it settles (was a local flag the old
  // deferredNavigate toggled).
  const billNavPending = navigation.state !== 'idle'
  const [newCommentIds, setNewCommentIds] = useState<Set<string>>(new Set())
  const [hoveredCommentUser, setHoveredCommentUser] = useState<string | null>(null)
  const [flashedCommentId, setFlashedCommentId] = useState<string | null>(null)
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // The navigation (location key) whose #comment-… hash was last scrolled to. A key, not the hash: clicking the
  // same backlink or "Go to comment" again navigates to the same hash, and that must scroll and flash again.
  const handledCommentJumpRef = useRef<string | null>(null)
  // The reply a backlink name is hovered or focused on (#1345): shown with the jump highlight, never scrolled to.
  const [backlinkHoverId, setBacklinkHoverId] = useState<string | null>(null)
  const [flashedSectionId, setFlashedSectionId] = useState<string | null>(null)
  const flashSectionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const handledSectionHashRef = useRef<string | null>(null)
  const [rolesData, setRolesData] = useState<Array<{ id: string; name: string; members: Array<{ id: string; name: string; title: string | null }> }>>([])
  const [usersData, setUsersData] = useState<Array<{ id: string; name: string; email: string; title: string | null; roles: { id: string; name: string }[] }>>([])
  const [customFieldDefs, setCustomFieldDefs] = useState<CustomFieldDef[]>([])
  const [editingPinnedFieldId, setEditingPinnedFieldId] = useState<string | null>(null)
  const [hoveredPinnedFieldId, setHoveredPinnedFieldId] = useState<string | null>(null)
  const [linkTarget, setLinkTarget] = useState<string | null>(null)
  const [linking, setLinking] = useState(false)
  // Linking needs a filed bill chosen; demo lock and an in-flight link are the
  // button's other disabled reasons.
  const linkGate = useRequiredSubmit({ missingRequired: !linkTarget, blocked: linking || demoLocked })
  const [deletingDraft, setDeletingDraft] = useState(false)
  // Why Discard draft (the button shown right after a draft is created) failed.
  const [discardError, setDiscardError] = useState<string | null>(null)
  // The overflow menu's delete failing, for example the server refusing a draft that has engagement (409).
  const [deleteError, setDeleteError] = useState<string | null>(null)
  // Whether this bill's page was reached straight from "Add draft bill" (the
  // marker in lib/justCreatedDraft.ts), read on arrival for this bill's id and
  // held in component state, so it survives the in-page number, year, and state
  // edits that navigate with replace, and a different bill's page starts without
  // it. The read happens during render (peek has no side effect, so StrictMode's
  // second render sees the same answer); the marker is removed in an effect
  // below, so a reload, back/forward, or a link finds none.
  const [arrival, setArrival] = useState<{ id: string | null; justCreated: boolean }>(
    () => ({ id: prefetchedBill?.id ?? null, justCreated: !!prefetchedBill?.id && peekJustCreatedDraft(prefetchedBill.id) }),
  )
  const arrivalId = bill?.id ?? null
  if (arrivalId !== null && arrival.id !== arrivalId) {
    setArrival({ id: arrivalId, justCreated: peekJustCreatedDraft(arrivalId) })
  }
  const justCreated = arrival.id === arrivalId && arrival.justCreated
  useEffect(() => {
    if (arrivalId) clearJustCreatedDraft(arrivalId)
  }, [arrivalId])
  const discardInFlight = useRef(false)
  // The page's toast for overflow-menu actions: Copy link's feedback, and a failed split.
  const [copyFeedback, setCopyFeedback] = useState<string | null>(null)
  const later = useDelayedReset()
  // Grouping by hand, from the overflow menu (admins).
  const [groupWithOpen, setGroupWithOpen] = useState(false)
  const [suggestionBusy, setSuggestionBusy] = useState(false)
  const [splitting, setSplitting] = useState(false)
  const [filedOptions, setFiledOptions] = useState<BillOption[]>([])
  const [editingDraftField, setEditingDraftField] = useState<'summary' | 'text' | 'title' | 'sponsor' | 'billNumber' | 'year' | 'state' | null>(null)
  const [hoveredDraftField, setHoveredDraftField] = useState<'summary' | 'text' | 'title' | 'sponsor' | 'billNumber' | 'year' | 'state' | null>(null)
  const [draftFieldError, setDraftFieldError] = useState<string | null>(null)
  // The authoritative single-state signal, from GET /bills/draft-defaults:
  // c.env.STATE when the tenant is configured for one state, null when it
  // tracks many. `null` (including before the call resolves, or if it fails)
  // offers the State editor; the client only ever hides it on positive
  // evidence of a configured state. Deliberately NOT derived from
  // /bills/facets — facets only reports states that already have bills, so it
  // cannot tell a single-state tenant from a multi-state one whose bills
  // happen to sit in one state. The real guarantee that a draft never ends up
  // with state='' is server-side (POST /bills/draft 400s on an empty resolved
  // state); this editor is the convenience that lets an admin satisfy it.
  const [tenantState, setTenantState] = useState<string | null>(null)
  // Option list for the State Picker only — NOT used to decide whether to
  // show the editor (that's tenantState above). Built from GET /bills/facets,
  // which only lists states that already have bills, so a tenant with none yet
  // (or a facets outage) gets a free-text input instead of a select it cannot
  // satisfy. `null` means unknown (still loading, or the call failed);
  // `statesResolved` distinguishes that from a genuine empty list.
  const [knownStates, setKnownStates] = useState<string[] | null>(null)
  const [statesResolved, setStatesResolved] = useState(false)
  // Pending edit values for the year/state Pickers, seeded from the bill's
  // current value when an editor is opened (see the "Edit year"/"Edit state"
  // button onClicks below) — Picker is a controlled component, unlike the
  // plain <input>s above which read their initial value via `defaultValue`.
  const [draftYearEdit, setDraftYearEdit] = useState('')
  const [draftStateEdit, setDraftStateEdit] = useState('')
  // The bill-number editor is controlled too, so its Save can grey out.
  const [draftNumberEdit, setDraftNumberEdit] = useState('')
  // The bill-number and State editors refuse a blank value with the quiet gate
  // (RequiredField.tsx): Save looks disabled and explains itself on hover,
  // focus, click, or Enter. Both gates reset whenever a draft editor opens or
  // closes, since Save unmounts without a leave or blur event.
  const draftNumberGate = useRequiredSubmit({ missingRequired: !draftNumberEdit.trim(), blocked: demoLocked })
  const draftStateGate = useRequiredSubmit({ missingRequired: !draftStateEdit.trim(), blocked: demoLocked })
  const resetDraftNumberGate = draftNumberGate.reset
  const resetDraftStateGate = draftStateGate.reset
  const closeDraftEditor = useCallback(() => {
    setEditingDraftField(null)
    setDraftFieldError(null)
    resetDraftNumberGate()
    resetDraftStateGate()
  }, [resetDraftNumberGate, resetDraftStateGate])

  const refreshSidebar = useSidebarRefresh()
  const { refresh: refreshNotifications, notifications } = useNotifications()
  const billRef = useRef<BillDetailData | null>(null)

  const applyBillData = useCallback((data: BillDetailData) => {
    followDiscussionSetting(data)
    setBill(data)
    setMyVote(data.myVote)
    setPriority(data.priority)
    setPriorityMeta(data.priorityMeta ?? null)
    setPosition(data.position?.position ?? null)
    setPositionMeta(data.position ? { setByName: data.position.setByName, updatedAt: data.position.updatedAt } : null)
    setVoteCounts(data.voteCounts)
    setComments(data.comments)
  }, [followDiscussionSetting])

  useEffect(() => {
    billRef.current = bill
  }, [bill])

  // Open by default when there is no AI analysis: subjects are then the page's only
  // topical signal, and collapsing them would hide the only thing worth seeing. Keyed
  // on bill.id only, deliberately, so a later in-place bill update (e.g. AI analysis
  // finishing) doesn't reopen or reclose a panel the reader already toggled.
  useEffect(() => {
    if (!bill) return
    setSubjectsOpen(!(bill.tenantSummary || bill.tags.length > 0 || bill.relevanceScore != null))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bill?.id])

  useEffect(() => {
    if (location.hash) return // hash handlers manage their own scroll
    getScrollContainer().scrollTo(0, 0)
  }, [billKey, location.hash])

  // Clean up flash timer on unmount
  useEffect(() => () => { if (flashTimerRef.current) clearTimeout(flashTimerRef.current) }, [])
  useEffect(() => () => { if (flashSectionTimerRef.current) clearTimeout(flashSectionTimerRef.current) }, [])

  // Scroll to and flash a comment when the URL hash is #comment-{id}
  useEffect(() => {
    if (!location.hash.startsWith('#comment-')) return
    const jump = `${location.key}${location.hash}`
    if (handledCommentJumpRef.current === jump) return
    const commentId = location.hash.slice('#comment-'.length)
    const el = document.getElementById(`comment-${commentId}`)
    if (!el) return // comments not yet rendered — will retry when comments.length changes
    handledCommentJumpRef.current = jump
    const rafId = requestAnimationFrame(() => {
      const rect = el.getBoundingClientRect()
      const container = getScrollContainer()
      const isInView = rect.top >= 64 && rect.bottom <= window.innerHeight
      const reduce = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
      if (!isInView) container.scrollTo({ top: container.scrollTop + rect.top - 80, behavior: reduce ? 'auto' : 'smooth' })
      setFlashedCommentId(commentId)
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current)
      flashTimerRef.current = setTimeout(() => { setFlashedCommentId(null); flashTimerRef.current = null }, 1500)
    })
    return () => cancelAnimationFrame(rafId)
  }, [location.key, location.hash, comments.length])

  // Whether the bill has extras for the "Additional information" fold-out: those placed in `panel`.
  const hasPanelExtras = placeExtras(bill?.extras?.fields ?? []).panel.length > 0

  // Scroll to and flash a section when the URL hash is #section-{name} or open text panel for #text-{docId}
  useEffect(() => {
    const hash = location.hash
    if (!hash.startsWith('#section-') && !hash.startsWith('#text-')) return
    // Each navigation has its own location key, so a link to a hash the page is
    // already on (the committee line's) is handled again, not skipped.
    const handled = `${location.key}${hash}`
    if (handledSectionHashRef.current === handled) return

    if (hash.startsWith('#text-')) {
      // A passage deep link (#1129), #text-{docId}:{start}-{end} or :p{page}, opens the bill text on that
      // document with the passage highlighted or at that page. A document the page doesn't know, or a passage
      // that doesn't fit, opens the bill text with no highlight. A hash with no passage opens the version.
      const target = parseTextHash(hash)
      const found = target && bill ? findHashDocument(target.docId, bill) : null
      if (target && !bill) return
      if (found && bill) {
        const isPdf = found.document.mime === 'application/pdf'
        const base = { key: ++passageKeyRef.current, billId: found.billId, billNumber: found.billNumber, document: found.document }
        handledSectionHashRef.current = handled
        setShowBillText(true)
        if (target?.range && !isPdf) {
          setRequestBillId(bill.id)
          setPassage({ ...base, matched: '', quoteAt: target.range, fromOffsets: true })
        } else if (target?.page && isPdf) {
          setRequestBillId(bill.id)
          // A PDF bill quote hands over its text with the click (#1348), to show above the page.
          setPassage({ ...base, quote: quotedTextOf(location.state), page: target.page })
        } else if (found.via === 'analysis') {
          setRequestBillId(bill.id)
          setDocRequest(base)
        } else {
          setRequestedDocId(found.document.docId)
        }
        return
      }
      const docId = target?.docId ?? hash.slice('#text-'.length)
      if (docId) {
        setRequestedDocId(docId)
        setShowBillText(true)
        handledSectionHashRef.current = handled
      }
      return
    }

    // #section-{name} — expand the collapsible if needed, then scroll + flash
    const sectionId = hash.slice(1) // e.g. 'section-actions'
    if (sectionId === 'section-actions') setShowActions(true)
    if (sectionId === 'section-amendments') setShowAmendments(true)
    if (sectionId === 'section-documents') setShowDocuments(true)
    if (sectionId === 'section-hearings') setShowHearings(true)
    // Only a bill with panel extras has the fold-out. Its others show elsewhere.
    if (sectionId === 'section-extras' && hasPanelExtras) setShowExtras(true)

    // setTimeout gives React one extra tick to flush collapsible expansion before measuring
    const timerId = setTimeout(() => {
      const el = document.getElementById(sectionId)
      if (!el) return
      handledSectionHashRef.current = handled
      const rect = el.getBoundingClientRect()
      const container = getScrollContainer()
      const isInView = rect.top >= 64 && rect.bottom <= window.innerHeight
      if (!isInView) container.scrollTo({ top: container.scrollTop + rect.top - 80, behavior: 'smooth' })
      setFlashedSectionId(sectionId)
      if (flashSectionTimerRef.current) clearTimeout(flashSectionTimerRef.current)
      flashSectionTimerRef.current = setTimeout(() => {
        setFlashedSectionId(null)
        flashSectionTimerRef.current = null
      }, 1500)
    }, 0)
    return () => clearTimeout(timerId)
  }, [location.hash, location.key, location.state, bill, hasPanelExtras])

  // Value-stable key: refresh() hands back a new array every time (a fresh parse
  // of the response, NotificationsContext.tsx), so depending on `notifications` itself
  // would make the effect below retrigger its own refresh in a loop — POST →
  // refresh() → new array identity → effect fires again → POST → ... forever,
  // for as long as the page stays open. Joining the ids means the effect only
  // reruns when this bill's notification set actually changes. The effect below reads
  // the ids back out of this string rather than re-deriving them from `notifications`,
  // so `notifications` is not one of its dependencies at all — which is what keeps the
  // dependency array exhaustive instead of needing a lint suppression. Notification ids
  // are uuids (or the demo seed's `lm-m-*`), so none of them contains a comma.
  const billNotificationIds = useMemo(
    () => notifications.filter(n => n.billId === bill?.id).map(n => n.id).sort().join(','),
    [notifications, bill?.id],
  )

  // Mark all of this bill's notifications as read when the page loads.
  // On a demo this is browser-local — the shared demo-user row and the reset cron
  // make the server's read_at useless there. See lib/demoReadState.ts.
  //
  // Waits for demoSettled because `demoMode` is false until GET /config resolves
  // (context/DemoContext.tsx), and this effect otherwise fires on the very first
  // render — so a cold direct load of a demo bill link would take the server
  // branch once and write read_at on the row every demo visitor shares.
  useEffect(() => {
    if (!bill?.id || !demoSettled) return
    if (demoMode) {
      markNotificationsRead(billNotificationIds ? billNotificationIds.split(',') : [], demoResetAt)
      void refreshNotifications()
      return
    }
    // With discussion off (#1172) there are no notifications to mark, and the route refuses.
    if (!discussionOn) return
    apiFetch(`/notifications/mark-read-by-bill/${bill.id}`, { method: 'POST' })
      .then(() => refreshNotifications())
      .catch(() => {})
  }, [bill?.id, refreshNotifications, demoMode, demoSettled, billNotificationIds, demoResetAt, discussionOn])

  useEffect(() => {
    apiFetch<CustomFieldDef[]>('/config/custom-fields')
      .then(setCustomFieldDefs)
      .catch(() => {})
  }, [])

  const navigateToBill = useCallback((path: string, state: { billPaths: string[]; currentIndex: number }) => {
    // Unsaved-text confirmation is handled globally by UnsavedNavGuard (useBlocker
    // in AppLayout), which intercepts this programmatic navigate() too — so no
    // local hasUnsaved() check here (it would double-prompt). The bill route's
    // loader fetches the destination bill; the router holds this page until it
    // resolves. `state` carries prev/next list context, not prefetched data.
    navigate(path, { state })
  }, [navigate])

  const fetchBillData = useCallback(async () => {
    const data = await apiFetch<BillDetailData>(apiPath)
    followDiscussionSetting(data)
    setVoteCounts(data.voteCounts)
    setMyVote(data.myVote)
    // A comment posted here but not yet read back is kept, unless discussion was turned off since: then none show.
    if (data.discussion === false) setComments(data.comments)
    else setComments(prev => {
      const apiIds = new Set(data.comments.map(c => c.id))
      const localOnly = prev.filter(c => !apiIds.has(c.id))
      return [...data.comments, ...localOnly]
    })
    setPriority(data.priority)
    setPosition(data.position?.position ?? null)
    setPositionMeta(data.position ? { setByName: data.position.setByName, updatedAt: data.position.updatedAt } : null)
    if (data.memberVotes !== undefined) setBill(b => b ? { ...b, memberVotes: data.memberVotes } : b)
  }, [apiPath, followDiscussionSetting])

  const refetchBill = useCallback(async () => {
    try {
      const startExternalId = billRef.current?.externalId
      const data = await apiFetch<BillDetailData>(apiPath)
      // Guard: if the user navigated to a different bill while we were fetching,
      // discard this response.
      if (data.externalId !== startExternalId) return
      applyBillData(data)
    } catch {
      // ignore — polling will retry
    }
  }, [apiPath, applyBillData])

  // The latest refetch, for a run that ends after the page moved on and so
  // would hold the refetch of the page it started on.
  const refetchBillRef = useRef(refetchBill)
  useEffect(() => { refetchBillRef.current = refetchBill }, [refetchBill])

  usePolling(fetchBillData, 15_000)

  useEffect(() => {
    setError(null)
    // billDetailLoader has already fetched the bill and handled the canonical-URL
    // redirect + 409 case, so just seed bill-derived state from it. Config is still
    // fetched here (it isn't part of the bill loader). Re-runs on bill change
    // (billKey), at which point useLoaderData has the new bill.
    setLoading(false)
    applyBillData(prefetchedBill)
    const today = todayIso()
    if ([...(prefetchedBill.calendar ?? []), ...(prefetchedBill.groupSupplements?.calendar ?? [])].some(e => e.date >= today)) setShowHearings(true)
    apiFetch<{ associationName: string; positionVocabulary: string[]; instanceDomains: Record<string, string>; orgNoun: string; attachments?: AttachmentLimits | null }>('/config')
      .then(cfg => setConfig({ positionVocabulary: cfg.positionVocabulary, instanceDomains: cfg.instanceDomains ?? {}, orgNoun: cfg.orgNoun, attachments: cfg.attachments ?? null }))
      .catch(() => {})
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [billKey])

  useEffect(() => {
    apiFetch<Array<{ id: string; name: string; members: Array<{ id: string; name: string; title: string | null }> }>>('/roles')
      .then(setRolesData)
      .catch(() => {})
    apiFetch<Array<{ id: string; name: string; email: string; title: string | null; roles: { id: string; name: string }[] }>>('/users')
      .then(setUsersData)
      .catch(() => {})
  }, [])

  useEffect(() => {
    if (!bill?.id) return
    let cancelled = false
    setChangeLog([])
    apiFetch<{ changes: ChangeRecord[] }>(`/bills/${bill.id}/changes`)
      .then(data => { if (!cancelled) setChangeLog(data.changes ?? []) })
      .catch(() => { if (!cancelled) setChangeLog([]) })
    return () => { cancelled = true }
  }, [bill?.id])

  // Load filed bills for the link-to-filed picker (drafts only, admin only)
  const isAdminUser = user?.role === 'admin' || user?.role === 'owner'
  useEffect(() => {
    if (!bill?.isDraft || !isAdminUser) return
    let cancelled = false
    apiFetch<BillOption[]>('/calendar/bill-options')
      .then(data => {
        if (cancelled) return
        // isDraft is part of BillOption now, so the local intersection type and
        // the field-stripping map it existed for both go away; the filter is
        // still what makes this picker filed-bills-only.
        setFiledOptions(data.filter(o => !o.isDraft && o.id !== bill.id))
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [bill?.id, bill?.isDraft, isAdminUser])

  // Ask whether this tenant is single-state, so the draft State editor below
  // is only offered where changing the state is meaningful. Only the
  // `tenantState` half of the response is used here — this page has no create
  // form to prefill. `?state=` is passed when the draft has one purely so
  // defaultDraftYear() doesn't ask central about an empty path segment.
  useEffect(() => {
    if (!bill?.isDraft || !isAdminUser) return
    const qs = bill.state ? `?state=${encodeURIComponent(bill.state)}` : ''
    let cancelled = false
    apiFetch<{ tenantState?: string | null }>('/bills/draft-defaults' + qs)
      .then(d => { if (!cancelled) setTenantState(d.tenantState ?? null) })
      .catch(() => { /* stay null — see the comment on tenantState */ })
    return () => { cancelled = true }
  }, [bill?.id, bill?.isDraft, bill?.state, isAdminUser])

  // Option list for the State Picker (see knownStates above) — fetched once
  // per draft, not tied to whether the editor is currently open.
  useEffect(() => {
    if (!bill?.isDraft || !isAdminUser) return
    let cancelled = false
    apiFetch<{ state: Record<string, number> }>('/bills/facets')
      .then(f => { if (!cancelled) setKnownStates(Object.keys(f.state).sort()) })
      .catch(() => { if (!cancelled) setKnownStates(null) })
      .finally(() => { if (!cancelled) setStatesResolved(true) })
    return () => { cancelled = true }
  }, [bill?.id, bill?.isDraft, isAdminUser])

  // Keyboard arrow navigation between bills
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (isEditableTarget(e.target)) return
      if (e.key === 'ArrowLeft' && prevPath) {
        navigateToBill(prevPath, { billPaths: navState!.billPaths!, currentIndex: navState!.currentIndex! - 1 })
      } else if (e.key === 'ArrowRight' && nextPath) {
        navigateToBill(nextPath, { billPaths: navState!.billPaths!, currentIndex: navState!.currentIndex! + 1 })
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [prevPath, nextPath, navState, navigateToBill])

  // Reflect votes from other pages immediately
  useEffect(() => {
    function handleVoteChanged(e: Event) {
      const { billId: votedId, newVote, prevVote } = (e as CustomEvent).detail
      if (votedId !== billRef.current?.id) return
      setMyVote(newVote ?? null)
      setVoteCounts(prev => {
        const vc = { ...prev }
        if (prevVote) vc[prevVote as keyof typeof vc] = Math.max(0, vc[prevVote as keyof typeof vc] - 1)
        if (newVote) vc[newVote as keyof typeof vc] = vc[newVote as keyof typeof vc] + 1
        vc.total = vc.support + vc.oppose + vc.neutral
        return vc
      })
    }
    window.addEventListener('bill-vote-changed', handleVoteChanged)
    return () => window.removeEventListener('bill-vote-changed', handleVoteChanged)
  }, [billId])

  async function handleVote(pos: 'support' | 'oppose' | 'neutral') {
    if (!bill) return
    const prevVote = myVote
    const prevCounts = voteCounts
    const isToggle = prevVote === pos
    // Apply the optimistic update up front, then revert to this snapshot if the
    // request fails — so a failed vote never leaves the count and selection
    // desynced (matches the Sidebar vote handler).
    if (isToggle) {
      setVoteCounts((prev) => ({ ...prev, [pos]: prev[pos] - 1, total: prev.total - 1 }))
      setMyVote(null)
    } else {
      setVoteCounts((prev) => {
        const next = { ...prev, [pos]: prev[pos] + 1 }
        if (prevVote) next[prevVote] -= 1
        else next.total = prev.total + 1
        return next
      })
      setMyVote(pos)
    }
    try {
      await apiFetch(`/bills/${bill.id}/votes`, {
        method: isToggle ? 'DELETE' : 'POST',
        ...(isToggle ? {} : { body: JSON.stringify({ position: pos }) }),
      })
    } catch {
      setVoteCounts(prevCounts)
      setMyVote(prevVote)
      return
    }
    refreshSidebar()
  }

  // Reply (#1344): quote the comment, or the part of it selected, in the composer.
  const composerRef = useRef<RichTextEditorHandle>(null)

  // Bill quotes (#1347): the composer matches a paste against the text the bill text panel has loaded, newest
  // version first, so it fetches nothing itself. The panel is keyed on the bill, and so is what it loaded.
  const loadedTextsRef = useRef(new Map<string, string>())
  const billQuoteBillRef = useRef(bill)
  billQuoteBillRef.current = bill
  // The panel reports the document it shows, and null when it unmounts, so this needs no reset of its own per bill.
  const shownDocIdRef = useRef<string | null>(null)
  useEffect(() => { loadedTextsRef.current = new Map() }, [bill?.id])
  const handleVersionShown = useCallback((docId: string | null) => { shownDocIdRef.current = docId }, [])
  const handleTextLoaded = useCallback((docId: string, html: string) => { loadedTextsRef.current.set(docId, html) }, [])
  const billQuoteSource = useCallback((): BillQuoteSource | null => {
    const b = billQuoteBillRef.current
    if (!b) return null
    // Only the PDF being looked at, and the newest version, are read: not every PDF on a paste of one's own words.
    const readable = readablePdfDocIds((b.texts ?? []).map(t => ({ docId: t.docId, pdf: t.mime === 'application/pdf' })), shownDocIdRef.current)
    return {
      billNumber: b.billNumber,
      // A PDF's text is read by pdf.js only when a paste needs it (#1348), from the URL the bill text panel shows it by.
      versions: (b.texts ?? []).map(t => t.mime === 'application/pdf' && readable.has(t.docId)
        ? { docId: t.docId, label: normalizeVersionNote(t.type), html: null, pdf: { url: `/api/bills/${b.id}/text/${t.docId}` } }
        : { docId: t.docId, label: normalizeVersionNote(t.type), html: loadedTextsRef.current.get(t.docId) ?? null }),
    }
  }, [])
  function handleReply(c: { id: string; userId: string; userName: string; content: string }) {
    const body = document.getElementById(`comment-${c.id}`)?.querySelector('[data-comment-body]') ?? null
    composerRef.current?.insertQuote(replyQuoteFor({ comment: c, body, selection: window.getSelection() }))
  }

  async function handlePostComment(content: string, attachmentIds: string[] = []) {
    if (!bill || (!content.trim() && attachmentIds.length === 0)) return
    const result = await apiFetch<{ id: string; content: string; createdAt: string; attachments?: AttachmentSummary[] }>(`/bills/${bill.id}/comments`, {
      method: 'POST',
      body: JSON.stringify(attachmentIds.length > 0 ? { content, attachmentIds } : { content }),
    })
    setComments((prev) => [...prev, {
      id: result.id,
      userId: user!.id,
      userName: displayName(user!),
      userTitle: user!.title,
      content: result.content,
      createdAt: result.createdAt,
      reactions: [],
      attachments: result.attachments ?? [],
    }])
    setNewCommentIds((prev) => new Set([...prev, result.id]))
  }

  // Toggle: clicking an emoji pill DELETEs the reaction if userReacted, otherwise POSTs it
  async function handleReaction(commentId: string, emoji: string) {
    const comment = comments.find((c) => c.id === commentId)
    if (!comment) return
    const existing = comment.reactions.find((r) => r.emoji === emoji)
    // The optimistic update must keep `reactors` (the hover name list) in step with
    // `count`/`userReacted`, or the current user's name would be missing (on add) or
    // linger (on remove) in the tooltip until the next poll. Match the server shape.
    const me = { name: displayName(user!) || 'You', title: user?.title ?? null }
    if (existing?.userReacted) {
      try {
        await apiFetch(`/comments/${commentId}/reactions/${encodeURIComponent(emoji)}`, { method: 'DELETE' })
        setComments((prev) => prev.map((c) =>
          c.id === commentId
            ? { ...c, reactions: c.reactions.map((r) => r.emoji === emoji ? { ...r, count: r.count - 1, userReacted: false, reactors: r.reactors.filter((x) => !(x.name === me.name && x.title === me.title)) } : r).filter((r) => r.count > 0) }
            : c,
        ))
      } catch (err) {
        console.error('Failed to delete reaction:', err)
      }
    } else {
      try {
        await apiFetch(`/comments/${commentId}/reactions`, { method: 'POST', body: JSON.stringify({ emoji }) })
        setComments((prev) => prev.map((c) =>
          c.id === commentId
            ? {
              ...c,
              reactions: existing
                ? c.reactions.map((r) => r.emoji === emoji ? { ...r, count: r.count + 1, userReacted: true, reactors: [...r.reactors, me] } : r)
                : [...c.reactions, { emoji, count: 1, userReacted: true, reactors: [me] }],
            }
            : c,
        ))
      } catch (err) {
        console.error('Failed to add reaction:', err)
      }
    }
  }

  async function handleDeleteComment(commentId: string) {
    if (!confirm('Remove this comment? It will no longer be visible, but may be retained for administrative data exports.')) return
    await apiFetch(`/comments/${commentId}`, { method: 'DELETE' })
    setComments((prev) => prev.filter((c) => c.id !== commentId))
  }

  async function handleSaveEdit(commentId: string, content: string) {
    // Text can be cleared from a comment that still has files.
    if (!content.trim() && !comments.find((c) => c.id === commentId)?.attachments?.length) return
    const newContent = content
    await apiFetch(`/comments/${commentId}`, {
      method: 'PATCH',
      body: JSON.stringify({ content: newContent }),
    })
    setComments((prev) => prev.map((c) => c.id === commentId ? { ...c, content: newContent } : c))
    setEditingCommentId(null)
  }

  function startAnalyzingPoll() {
    if (!bill) return
    setPendingPromote(true)
    setPromoteOutcomeMsg(null)
    // Also clear a stale POST error: the box renders `promoteError ?? outcome`,
    // so a leftover error from an earlier failed run would mask this run's
    // outcome. handlePromote clears both, but the triage call sites don't.
    setPromoteError(null)
    const baselineProcessedAt = bill.aiProcessedAt
    const baselineSkipReason = bill.aiSkipReason
    const billId = bill.id
    void pollForAnalysis({
      fetchSnapshot: async () => {
        const r = await fetch(`/api/bills/${billId}`, { credentials: 'include' })
        return r.ok ? await r.json() : null
      },
      baselineProcessedAt,
      baselineSkipReason,
    }).then((outcome) => {
      setPendingPromote(false)
      setPromoteOutcomeMsg(analysisOutcomeMessage(outcome))
      if (outcome !== 'timeout') refetchBill()
    })
  }

  async function handlePromote() {
    if (!bill) return
    setPromoting(true)
    setPromoteError(null)
    setPromoteOutcomeMsg(null)
    try {
      const res = await fetch(`/api/admin/promote-bill/${bill.id}`, {
        method: 'POST',
        credentials: 'include',
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({ error: res.statusText }))
        throw new Error(data.error ?? `Promote failed (${res.status})`)
      }
      // A raw fetch, so apiFetch did not note it: promoting changes the bills page's counts.
      noteOwnWrite()
      startAnalyzingPoll()
    } catch (e) {
      setPromoteError(e instanceof Error ? e.message : String(e))
    } finally {
      setPromoting(false)
    }
  }

  // Discard draft: the one-click undo for a draft just created from the bills
  // page. No confirm while nothing has been added to the draft. If something has
  // (the server refuses with 409), it asks first, naming what goes with the draft,
  // and only then deletes it with its engagement. The overflow menu's "Delete
  // this draft bill" always confirms.
  async function handleDiscardDraft() {
    // A ref, not `deletingDraft`: a second click can land before the first one's
    // re-render disables the button (as AddDraftButton's inFlight guard says).
    if (!bill || discardInFlight.current || deletingDraft || demoLocked) return
    discardInFlight.current = true
    setDeletingDraft(true)
    setDiscardError(null)
    const stop = () => {
      discardInFlight.current = false
      setDeletingDraft(false)
    }
    try {
      try {
        await apiFetch(`/bills/${bill.id}`, { method: 'DELETE' })
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 409)) throw err
        const preview = await fetchDraftDeletePreview({ ids: [bill.id] })
        if (!window.confirm(singleDraftDeleteConfirm(preview))) {
          stop()
          return
        }
        // Only a confirm that named the work lets the server delete it, as in the overflow menu.
        try {
          await apiFetch(`/bills/${bill.id}${hasEngagement(preview) ? '?includeEngaged=1' : ''}`, { method: 'DELETE' })
        } catch (second) {
          throw refusedAfterPreview(second)
        }
      }
      navigate('/bills')
    } catch (err) {
      setDiscardError(err instanceof ApiError ? err.message : 'Failed to discard draft.')
      stop()
    }
  }

  // A 409 after a preview means the draft gained work since: say so, and that trying again shows what goes with it.
  function refusedAfterPreview(err: unknown): unknown {
    return err instanceof ApiError && err.status === 409 ? new ApiError(409, GAINED_ENGAGEMENT) : err
  }

  // The overflow menu's "Delete this draft bill": asks the server what the draft
  // holds, confirms with that, and sends includeEngaged only when the confirm
  // named work that goes with it.
  async function handleDeleteDraft() {
    if (!bill || deletingDraft || demoLocked) return
    setDeletingDraft(true)
    setDeleteError(null)
    try {
      const preview = await fetchDraftDeletePreview({ ids: [bill.id] })
      if (!window.confirm(singleDraftDeleteConfirm(preview))) {
        setDeletingDraft(false)
        return
      }
      await apiFetch(`/bills/${bill.id}${hasEngagement(preview) ? '?includeEngaged=1' : ''}`, { method: 'DELETE' })
        .catch((err: unknown) => { throw refusedAfterPreview(err) })
      navigate('/bills')
    } catch (err) {
      setDeleteError(err instanceof ApiError ? err.message : 'Failed to delete draft.')
      setDeletingDraft(false)
    }
  }

  async function handleLinkDraft() {
    if (!bill || !linkTarget || demoLocked) return
    if (!window.confirm('Link this draft to the filed bill? The draft will be retired and all votes, positions, comments, notes, custom fields, and calendar events will be moved to the filed bill. This cannot be undone.')) return
    setLinking(true)
    try {
      const result = await apiFetch<{ ok: boolean; filedBillId: string }>(`/bills/${bill.id}/link`, {
        method: 'POST',
        body: JSON.stringify({ filedBillId: linkTarget }),
      })
      navigate('/bills/' + result.filedBillId)
    } catch (err) {
      alert(err instanceof ApiError ? err.message : 'Failed to link bill.')
    } finally {
      setLinking(false)
    }
  }

  async function handleRegenerate() {
    if (regenerating || demoLocked || !bill) return
    // Belt and braces behind the menu gate. A never-analyzed stub has no full
    // text at CENTRAL yet — the consumer's hasFullText check reads central's
    // payload (api/src/queue/processor.ts), not the tenant's store — so
    // reprocess-bill would queue a run the consumer immediately skips.
    // Promoting is the operation the caller actually wants there.
    //
    // A bill that WAS analyzed and later had match_type cleared (central can
    // send matchType: null, and nothing wipes the analysis fields) still has
    // text at central, so reprocess-bill works and is the only path with
    // anywhere to render its outcome — the promote box only renders under
    // !bill.aiProcessedAt. Hence the aiProcessedAt half of this guard: do not
    // widen it back to matchType alone.
    //
    // The guard reads this page's own bill, so it applies only when this page's
    // own bill is the one that would be re-analyzed. On a pulled companion's
    // page that is another bill, one with an analysis to show.
    // While the group's lead has no analysis, Regenerate analyzes the lead
    // (as a group analysis if it is untracked), never promoting it, and the
    // run lands once the lead's analysis is the one the page shows.
    const lead = bill.regenerateBill ?? null
    const targetId = lead?.id ?? bill.analysisBillId ?? bill.id
    const other = targetId !== bill.id
    if (!lead && !other && bill.matchType === null && !bill.aiProcessedAt) return handlePromote()
    // Regenerate re-analyzes the bill whose analysis this page shows (#563):
    // its own, or on a companion group's page the lead's (or the member's
    // shown while the lead has none),
    // whose analysis time is what this run moves. Without the server's
    // analysis fields, that is this bill.
    const hasAnalysisBill = bill.analysisBillId != null
    const targetExternalId = lead ? lead.externalId : other ? bill.analysisBillExternalId : bill.externalId
    const targetNumber = lead ? lead.billNumber : other ? (bill.analysisBillNumber ?? null) : bill.billNumber
    const prevProcessedAt = lead ? lead.aiProcessedAt : hasAnalysisBill ? (bill.analysisAiProcessedAt ?? null) : bill.aiProcessedAt
    const prevSkipReason = lead ? lead.aiSkipReason : hasAnalysisBill ? (bill.analysisAiSkipReason ?? null) : bill.aiSkipReason
    const run = ++regenerateRun.current
    setRegenerateError(null)
    setRegenerateNotice(null)
    setRegenerateOtherBill(other ? targetNumber : null)
    setRegenerating(true)
    try {
      const res = await fetch(`/api/admin/reprocess-bill/${encodeURIComponent(targetExternalId ?? targetId)}`, {
        method: 'POST',
        credentials: 'include',
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({ error: res.statusText }))
        throw new Error(data.error ?? `Regenerate failed (${res.status})`)
      }
      const outcome = await pollForAnalysis({
        // This page's detail, read as the target's: its analysis fields are
        // those of whichever bill the page shows, and they name it, so a group
        // that changes under the run ends it as 'moved' instead of a timeout.
        fetchSnapshot: async (): Promise<AnalysisSnapshot | null> => {
          const r = await fetch(`/api/bills/${bill.id}`, { credentials: 'include' })
          if (!r.ok) return null
          const d = await r.json() as BillDetailData
          // Still waiting on the lead: its own fields, named as the target.
          if (d.regenerateBill && d.regenerateBill.id === targetId) {
            return { aiProcessedAt: d.regenerateBill.aiProcessedAt, aiSkipReason: d.regenerateBill.aiSkipReason, textStatus: d.regenerateBill.textStatus, analysisBillId: targetId }
          }
          if (d.analysisBillId == null) return d
          return {
            aiProcessedAt: d.analysisAiProcessedAt ?? null,
            aiSkipReason: d.analysisAiSkipReason ?? null,
            textStatus: d.analysisTextStatus ?? null,
            analysisBillId: d.analysisBillId,
          }
        },
        baselineProcessedAt: prevProcessedAt,
        baselineSkipReason: prevSkipReason,
        expectedBillId: targetId,
      })
      // Ends only the run that is still this page's: not one the admin has since left.
      // But the analysis it produced is the analyzed bill's, so a page the admin
      // moved to that shows that analysis (the bill's own, or a companion's of
      // it) reloads to pick it up (#601), saying nothing about the run.
      if (regenerateRun.current !== run) {
        const now = billRef.current
        if (outcome !== 'timeout' && now && (now.analysisBillId ?? now.id) === targetId) void refetchBillRef.current()
        return
      }
      setRegenerating(false)
      setRegenerateOtherBill(null)
      const message = regenerateOutcomeMessage(outcome, { billNumber: targetNumber, other })
      // A run that landed on another bill, or whose group changed under it,
      // reports what happened. Only a run that failed is an error.
      if (outcome === 'analyzed' || outcome === 'moved') setRegenerateNotice(message)
      else setRegenerateError(message)
      if (outcome !== 'timeout') refetchBill()
    } catch (e) {
      if (regenerateRun.current !== run) return
      setRegenerating(false)
      setRegenerateOtherBill(null)
      setRegenerateError(e instanceof Error ? e.message : String(e))
    }
  }

  if (loading) return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '50vh' }}>
      <span style={{ display: 'inline-block', width: 20, height: 20, border: `2.5px solid ${color.borderStrong}`, borderTopColor: color.accentBlue, borderRadius: '50%', animation: 'spin 0.7s linear infinite' }} />
    </div>
  )
  if (error || !bill) return <div style={{ padding: 32, color: color.textErrorRed }}>{error ?? 'Bill not found.'}</div>

  const isAdmin = user?.role === 'admin' || user?.role === 'owner'

  // "Is there analysis to re-generate?" — the single predicate behind both the
  // overflow menu's Re-generate item and the AI summary section's presence.
  // Sharing it is what makes a second progress box impossible: the section
  // cannot appear for a bill the menu won't offer the action on.
  const hasAnalysis = !!bill.tenantSummary || bill.tags.length > 0 || bill.relevanceScore != null

  // Claim links (#571): the shown analysis's resolved claims, each linked to its
  // passage. The analysis's bill can be another member of the group, whose
  // document the links open, never this bill's own text. When the analysis is
  // this bill's, its pinned document must still be one of its texts (the server
  // checked another member's).
  const claimSources = bill.claimSources ?? null
  const claimLinks = claimSources && (claimSources.billId !== bill.id || bill.texts.some(t => t.docId === claimSources.document.docId))
    ? linkableClaims(claimSources, bill.claimLinksEnabled)
    : []
  // Each citation's href is its passage deep link (#1129), so a copied citation opens the passage wherever it is pasted.
  const summaryClaimLinks = claimSources ? claimLinks.map(l => ({ ...l, href: passageHash(claimSources.document.docId, l) })) : claimLinks
  // A summary from another member of the group says whose it is, links or not (#560).
  const borrowedFrom = bill.analysisBillId && bill.analysisBillId !== bill.id && bill.analysisBillNumber
    ? { billId: bill.analysisBillId, billNumber: bill.analysisBillNumber }
    : null
  // The document the shown analysis read (#601). With the server's analysis
  // fields it is that bill's, which on a companion's page is not in this bill's
  // text list, so opening it asks the panel for another bill's document. A
  // server that predates them describes only this bill's own.
  const analysisText = bill.analysisLastAiText !== undefined
    ? bill.analysisLastAiText
    : (bill.texts.find(t => t.docId === bill.lastAiTextDocId) ?? null)
  const analysisTextIsOwn = !bill.analysisBillId || bill.analysisBillId === bill.id
  // With the group's texts the analysis's document is a version in the list, so it is selected there (#712).
  const analysisTextInGroupTexts = !!analysisText && !!bill.groupTexts?.some(g => g.texts.some(t => t.docId === analysisText.docId))
  const openClaim = (index: number, opener?: HTMLElement) => {
    const link = claimLinks.find(c => c.index === index)
    if (!link || !claimSources) return
    setShowBillText(true)
    setRequestBillId(bill.id)
    const base = {
      key: ++passageKeyRef.current,
      billId: claimSources.billId,
      billNumber: claimSources.billId === bill.id ? bill.billNumber : (bill.analysisBillNumber ?? null),
      document: claimSources.document,
    }
    // A PDF claim opens its page and shows its quote (#572), an HTML claim its highlighted passage (#571).
    setPassage('quote' in link
      ? { ...base, quote: link.quote, page: link.page, opener: opener ?? null, ...(link.rest ? { rest: link.rest } : {}) }
      : { ...base, matched: link.matched, quoteAt: link.quoteAt, ...(link.rest ? { rest: link.rest } : {}) })
  }

  // Separators between collapsible sections — no border above the first one.
  // A claim's passage opens the bill text even where this bill has none of its own.
  const groupVersionCount = (bill.groupTexts ?? []).reduce((n, g) => n + g.texts.length, 0)
  const hasBillText = (bill.texts.length > 0 && !!bill.textR2Key) || groupVersionCount > 0 || shownPassage !== null || shownDocRequest !== null
  // On a grouped page these panels read across the group (#1157): the page's rows, then each companion's.
  const groupSupp = bill.groupSupplements
  const amendmentRows = groupedRows(bill.amendments, bill.billNumber, groupSupp, groupSupp?.amendments).filter(r => r.row.url || r.row.stateLink)
  const hearingRows = groupedRows(bill.calendar, bill.billNumber, groupSupp, groupSupp?.calendar)
  const documentRows = groupedRows(bill.supplements, bill.billNumber, groupSupp, groupSupp?.supplements).filter(r => r.row.stateLink || r.row.url)
  // One badge column width for every list of a grouped page (#1154), set by the longest bill number in any of
  // them, so badges line up down each list and across Actions, Amendments, Hearings, and Documents. Left out
  // for a bill in no group, whose rows have no badge column.
  const badgeWidth = groupSupp || bill.groupActions
    ? badgeColumnWidth([bill.billNumber, ...(bill.groupBills ?? []).map(g => g.billNumber), ...(bill.groupActionSources ?? []).map(s => s.billNumber),
        ...[...amendmentRows, ...hearingRows, ...documentRows].flatMap(r => r.billNumber === null ? [] : [r.billNumber])], multiState)
    : undefined
  const hasAmendments = amendmentRows.length > 0
  // The same condition that renders the Actions section below.
  const hasActions = !!(bill.lastAction || (bill.groupActions?.length ?? 0) > 0 || (bill.groupSupplements?.votes.length ?? 0) > 0 || (bill.groupActionSources ?? []).some(s => s.lastAction && s.lastActionDate))
  const hasHearings = hearingRows.length > 0
  const hasDocuments = documentRows.length > 0
  // An untriaged new match is an amber state of the priority control. This page
  // keeps its own priority and dismissed state, so it can show the change at once.
  const isNewMatch = isUntriagedNewMatch({ ...bill, priority }) && !triageDismissed
  const headerCompanions = (bill.groupBills ?? []).filter(g => g.billId !== bill.id)
  return (
    <div className="bill-detail-outer" style={{ padding: '24px 32px', maxWidth: 1100, margin: '0 auto' }}>
      <style>{`
        @keyframes slideInComment {
          from { opacity: 0; transform: translateY(18px); }
          to   { opacity: 1; transform: translateY(0); }
        }
        .comment-new { animation: slideInComment 0.38s cubic-bezier(0.16, 1, 0.3, 1) both; }
        .comment-reply { opacity: 0.45; transition: opacity 0.15s ease; }
        .comment-row:hover .comment-reply, .comment-row:focus-within .comment-reply, .comment-reply:focus-visible { opacity: 1; }
        @media (hover: none) { .comment-reply { opacity: 1; } }
      `}</style>

      {/* The overflow menu's "Delete this draft bill" failing, such as the server refusing a draft with engagement. */}
      {isAdmin && bill.isDraft && deleteError && (
        <div role="alert" style={{ marginBottom: 12, overflowWrap: 'anywhere', fontSize: fontSize.sm, color: color.textErrorRed }}>{deleteError}</div>
      )}

      {/* Only on arrival from "Add draft bill": the marker is read once on arrival
          (lib/justCreatedDraft.ts), so a reload, a link, or any other visit to
          the draft never shows this. */}
      {isAdmin && bill.isDraft && justCreated && (
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 12px', marginBottom: 12 }}>
          <button
            type="button"
            onClick={handleDiscardDraft}
            disabled={deletingDraft || demoLocked}
            title={demoLocked ? 'Locked in demo mode' : undefined}
            aria-busy={deletingDraft || undefined}
            style={{
              fontFamily: 'inherit', fontSize: fontSize.sm, fontWeight: fontWeight.medium,
              padding: '4px 6px', border: 'none', background: 'none', color: color.textSecondary,
              cursor: demoLocked ? 'not-allowed' : deletingDraft ? 'default' : 'pointer',
              opacity: demoLocked ? 0.6 : 1,
            }}
          >
            Discard draft
          </button>
          {discardError && (
            <span role="alert" style={{ minWidth: 0, overflowWrap: 'anywhere', fontSize: fontSize.sm, color: color.textErrorRed }}>{discardError}</span>
          )}
        </div>
      )}

      {/* Static info block */}
      <div style={{ ...CARD, padding: '20px 24px' }}>
        <DismissAnnouncement message={dismissAnnouncement} />

        {/* Chip strip. One wrapping line on a desktop. On a phone mobile.css re-flows it by class name into
            three rows (bill and status with the menu, session and updated, priority), using the two
            .bill-header-break spans, which a desktop never shows. */}
        <div className="bill-header-strip" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: priorityMeta ? 20 : headerCompanions.length > 0 ? 8 : 12 }}>
          {/* This page's bill alone: the status, sponsors, and referrals here are its own.
              The group's other bills are on the "Grouped with" line below. */}
          <div data-testid="bill-header-badge" style={{ display: 'contents' }}>
            <BillBadge
              billNumber={bill.billNumber}
              state={bill.state}
              isDraft={bill.isDraft}
              stateUrl={(() => {
                if (!config || !multiState) return undefined
                const isHub = window.location.hostname === 'staging.example.com' || window.location.hostname === 'staging.example.org' || window.location.hostname === 'localhost'
                const instanceDomain = config.instanceDomains[bill.state]
                if (!isHub || !instanceDomain) return undefined
                return `https://${instanceDomain}${window.location.pathname}`
              })()}
            />
          </div>
          {bill.isDraft ? <DraftChip /> : (
            <StatusChip status={decodeStatus(bill.status)} onClick={() => navigate(billsListPath({ status: [bill.status] }))} />
          )}
          <span aria-hidden="true" className="bill-header-break bill-header-break-1" />
          <span className="bill-header-meta" style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', minWidth: 0 }}>
          {bill.session && (
            <SessionChip
              session={bill.session}
              past={isPastBill(bill)}
              // The chip opens the Bills page filtered to this named session in this jurisdiction (#1332). A draft has no named
              // session, so its chip keeps the year link, and without a usable yearStart (null or 0) it is plain text.
              onClick={bill.isDraft
                ? (bill.yearStart
                  ? () => navigate(billsListPath({ year: [String(bill.yearStart)], ...(bill.state ? { state: [bill.state] } : {}) }))
                  : undefined)
                : () => navigate(billsListPath({ sessionName: [bill.state ? `${bill.state}:${bill.session}` : bill.session] }))}
            />
          )}
          <ChangeHistoryTooltip
            changes={changeLog}
            lastActionDate={bill.lastActionDate}
            relativeTime={relativeTime}
          />
          </span>
          <span aria-hidden="true" className="bill-header-break bill-header-break-2" />
          <span className="bill-header-right" style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className="bill-header-priority-slot" style={{ display: 'flex', alignItems: 'center' }}>
            {isAdmin
              ? (
                <div className="bill-header-priority" style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', position: 'relative' }}>
                  {(() => {
                    const control = (
                      <CompactPrioritySelect
                        billId={bill.id}
                        current={priority}
                        onChange={(p, result) => {
                          setPriority(p)
                          setPriorityMeta(p ? { setByName: displayName(user!), updatedAt: displayNowIso() } : null)
                          refreshSidebar()
                          if (result?.promoted) startAnalyzingPoll()
                        }}
                        newMatch={isNewMatch}
                        onDismiss={() => { setTriageDismissed(true); setDismissAnnouncement('Dismissed'); refreshSidebar() }}
                        endedSession={endedSessionLabel(bill)}
                      />
                    )
                    // Only a new match's control needs a word: its label alone does not say what to do.
                    return isNewMatch ? <HoverTooltip text="New keyword match — set a priority or dismiss">{control}</HoverTooltip> : control
                  })()}
                  {priorityMeta && (
                    <div className="bill-header-priority-meta" title={absoluteTime(priorityMeta.updatedAt)} style={{ ...CHROME_TEXT, marginTop: 3, cursor: 'default', position: 'absolute', top: '100%', left: 0, whiteSpace: 'nowrap' }}>
                      Set by {priorityMeta.setByName} · {relativeTime(priorityMeta.updatedAt)}
                    </div>
                  )}
                </div>
              )
              : priority
                ? (
                  <div className="bill-header-priority" style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', position: 'relative' }}>
                    <PriorityBadge priority={priority} onClick={() => navigate(billsListPath({ priority: [priority] }))} />
                    {priorityMeta && (
                      <div className="bill-header-priority-meta" title={absoluteTime(priorityMeta.updatedAt)} style={{ ...CHROME_TEXT, marginTop: 3, cursor: 'default', position: 'absolute', top: '100%', left: 0, whiteSpace: 'nowrap' }}>
                        Set by {priorityMeta.setByName} · {relativeTime(priorityMeta.updatedAt)}
                      </div>
                    )}
                  </div>
                )
                : isNewMatch ? <NewMatchChip /> : null
            }
            </span>
            <span className="bill-header-actions" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {(prevPath || nextPath) && (
              <>
                <button
                  onClick={() => prevPath && navigateToBill(prevPath, { billPaths: navState!.billPaths!, currentIndex: navState!.currentIndex! - 1 })}
                  disabled={!prevPath || billNavPending}
                  style={{ fontSize: fontSize.sm, color: prevPath ? color.linkBlue : color.borderStrong, background: 'none', border: 'none', cursor: prevPath && !billNavPending ? 'pointer' : 'default', padding: '2px 4px' }}
                  title="Previous bill"
                  aria-label="Previous bill"
                ><BillNavArrow direction="up" /></button>
                <button
                  onClick={() => nextPath && navigateToBill(nextPath, { billPaths: navState!.billPaths!, currentIndex: navState!.currentIndex! + 1 })}
                  disabled={!nextPath || billNavPending}
                  style={{ fontSize: fontSize.sm, color: nextPath ? color.linkBlue : color.borderStrong, background: 'none', border: 'none', cursor: nextPath && !billNavPending ? 'pointer' : 'default', padding: '2px 4px' }}
                  title="Next bill"
                  aria-label="Next bill"
                ><BillNavArrow direction="down" /></button>
              </>
            )}
            <OverflowMenu rows={(() => {
              const menuRows: OverflowMenuRow[] = [
                {
                  key: 'copy-link',
                  label: 'Copy link to bill',
                  description: 'Only members of this FloorVote can open this link.',
                  onSelect: async () => {
                    try {
                      await navigator.clipboard.writeText(window.location.href)
                      setCopyFeedback('Link copied — only members of this FloorVote can open it.')
                      later('copyFeedback', () => setCopyFeedback(null), 3000)
                    } catch {
                      setCopyFeedback("Couldn't copy — copy the address bar instead.")
                      later('copyFeedback', () => setCopyFeedback(null), 4000)
                    }
                  },
                },
              ]
              // Re-generate replaces existing AI output. Offering it on a bill
              // that has none sent an un-promoted stub down the reprocess path,
              // where the queue consumer skips AI for want of bill text — so it
              // spun for three minutes and produced nothing. Those bills get the
              // in-page "Run analysis" button instead, which promotes
              // via central and fetches the text first.
              // Drafts are excluded too: a draft can carry a hand-written
              // tenantSummary, but it has no externalId, so reprocess-bill
              // would post a local UUID central has never heard of — and the
              // error would render inside an AnalysisBox that drafts never show.
              if (isAdmin && !bill.isDraft && hasAnalysis) {
                menuRows.push({
                  key: 'regenerate',
                  label: 'Re-generate AI summary, tags, and relevance',
                  description: REGENERATE_PRESERVES_DESCRIPTION,
                  onSelect: handleRegenerate,
                  disabled: regenerating || demoLocked,
                })
              }
              // Grouping by hand (#382). A draft has no legislative record to
              // share a group with: linking it to its filed bill does that.
              const groupBills = bill.groupBills ?? []
              if (isAdmin && !bill.isDraft) {
                menuRows.push({
                  key: 'group-with',
                  label: 'Group with…',
                  description: `Share ${groupSharedThings(config?.orgNoun ?? DEFAULT_ORG_NOUN, customFieldDefs.length > 0)} with an identical bill.`,
                  disabled: demoLocked,
                  onSelect: () => setGroupWithOpen(true),
                })
              }
              if (isAdmin && groupBills.length > 1) {
                menuRows.push({
                  key: 'split',
                  label: 'Split from group',
                  description: `Give ${bill.billNumber} back its own ${groupSharedThings(config?.orgNoun ?? DEFAULT_ORG_NOUN, customFieldDefs.length > 0)}.`,
                  disabled: splitting || demoLocked,
                  onSelect: async () => {
                    if (splitting || demoLocked) return
                    setSplitting(true)
                    try {
                      // The server says what the split would leave, so the
                      // confirmation can name bills that would come apart.
                      const preview = await apiFetch<{ billNumber: string; parts: GroupBill[][] }>(`/bills/${bill.id}/split-preview`)
                      if (!window.confirm(splitConfirmText(bill.billNumber, preview.parts.map(part => part.map(b => b.billNumber)), config?.orgNoun ?? DEFAULT_ORG_NOUN, customFieldDefs.length > 0))) return
                      await apiFetch(`/bills/${bill.id}/split`, { method: 'POST' })
                      await refetchBill()
                    } catch {
                      setCopyFeedback("Couldn't split the bill from its group. Try again.")
                      later('copyFeedback', () => setCopyFeedback(null), 4000)
                    } finally {
                      setSplitting(false)
                    }
                  },
                })
              }
              if (isAdmin && bill.isDraft) {
                menuRows.push({
                  key: 'delete-draft',
                  label: 'Delete this draft bill',
                  description: 'Permanently removes this draft. Any votes, comments, notes, and positions on it go too. To keep them, link it to its filed bill instead.',
                  tone: 'danger',
                  disabled: deletingDraft || demoLocked,
                  onSelect: handleDeleteDraft,
                })
              }
              return menuRows
            })()} />
            </span>
          </span>
        </div>

        {/* The group's other bills, each with its own status, in the order the group lists them. */}
        {headerCompanions.length > 0 && (
          <div data-testid="grouped-with-line" role="group" aria-labelledby="grouped-with-label" style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '6px 12px', margin: '0 0 12px', fontSize: fontSize.sm, color: color.textMuted }}>
            <span id="grouped-with-label">Grouped with</span>
            {headerCompanions.map(g => (
              <span key={g.billId} data-testid="grouped-with-member" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap' }}>
                <CompanionBadge billId={g.billId} billNumber={g.billNumber} groupBills={bill.groupBills} sentence={companionSentence('member', g.billNumber)} inline />
                <StatusChip mini capWidth status={decodeStatus(g.status)} />
              </span>
            ))}
          </div>
        )}

        {bill.isDraft && (
          <div style={{ background: color.bgAmberPriority, border: `1px solid ${color.borderAmber}`, borderRadius: radius.md, padding: '10px 14px', marginBottom: 10, fontSize: fontSize.sm, color: color.textAmberWarning }}>
            <p style={{ margin: '0 0 10px', fontWeight: fontWeight.medium, lineHeight: 1.5 }}>
              An admin added this draft pre-filed bill. When the associated bill is filed, link it here to transfer all votes, positions, comments, notes, custom fields, and calendar events to the filed bill:
            </p>
            {isAdmin ? (
              <div role="group" aria-label="Link to filed bill" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <label htmlFor="link-draft-target" style={{ ...FORM_LABEL, color: color.textAmberWarning, marginBottom: 0 }}>Filed bill</label>
                {/* Picker + link button on one row */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <div style={{ flex: 1 }}>
                    <BillPicker
                      options={filedOptions}
                      value={linkTarget ? [linkTarget] : []}
                      onChange={ids => setLinkTarget(ids[0] ?? null)}
                      multiState={filedOptions.some(o => o.state !== filedOptions[0]?.state)}
                      single
                      inputId="link-draft-target"
                      required
                    />
                  </div>
                  <button
                    type="button"
                    {...linkGate.buttonProps(handleLinkDraft)}
                    style={{
                      ...primaryButtonColors(linkGate.disabled), border: 'none', borderRadius: radius.md,
                      padding: '8px 14px', cursor: linkGate.disabled ? 'not-allowed' : 'pointer',
                      fontSize: fontSize.sm, fontWeight: fontWeight.medium, lineHeight: 1.4, whiteSpace: 'nowrap',
                    }}
                  >
                    {linking ? 'Linking…' : 'Link & merge into filed bill'}
                  </button>
                </div>
                {/* Below the picker-and-button row, never in it: revealing it must not move the button. */}
                <MissingRequiredReason {...linkGate.reasonProps} style={{ color: color.textAmberWarning, alignSelf: 'flex-end', marginTop: -4 }} />
              </div>
            ) : null}
          </div>
        )}

        <OtherSessionNotice choices={bill.otherSessionMatches ?? []} />

        {bill.isDraft && isAdmin && editingDraftField === 'title' ? (
          <div style={{ marginBottom: 4 }}>
            <form
              onSubmit={async (e) => {
                e.preventDefault()
                if (demoLocked) return
                const form = e.currentTarget
                // A blank value clears the title: a draft may be untitled, and
                // then shows as "Untitled draft" (shared/billTitle.ts).
                const val = (form.elements.namedItem('draftTitle') as HTMLInputElement).value.trim()
                try {
                  await apiFetch(`/bills/${bill.id}/draft`, { method: 'PATCH', body: JSON.stringify({ title: val }) })
                  setBill(prev => prev ? { ...prev, title: val } : prev)
                  setEditingDraftField(null)
                  setDraftFieldError(null)
                } catch (err) {
                  setDraftFieldError(err instanceof ApiError ? err.message : 'Failed to save title.')
                }
              }}
              style={{ display: 'flex', gap: 8, alignItems: 'center' }}
            >
              <input
                name="draftTitle"
                defaultValue={bill.title ?? ''}
                // eslint-disable-next-line jsx-a11y/no-autofocus -- pre-existing: focus follows the user's own click/Enter into edit mode, out of scope for this task's focus-management redesign
                autoFocus
                onKeyDown={e => { if (e.key === 'Escape') { setEditingDraftField(null); setDraftFieldError(null) } }}
                style={{
                  flex: 1,
                  fontSize: fontSize.xxxl,
                  fontWeight: fontWeight.bold,
                  fontFamily: "'Source Serif 4', serif",
                  border: `1px solid ${color.borderStrong}`,
                  borderRadius: radius.md,
                  padding: '4px 8px',
                  color: color.textPrimary,
                  background: color.white,
                }}
              />
              <button type="submit" style={{ fontSize: fontSize.sm, fontWeight: fontWeight.medium, ...primaryButtonColors(false), border: 'none', borderRadius: radius.md, padding: '6px 12px', cursor: 'pointer' }}>Save</button>
              <button type="button" onClick={() => { setEditingDraftField(null); setDraftFieldError(null) }} style={{ fontSize: fontSize.sm, color: color.textMuted, background: 'none', border: 'none', cursor: 'pointer', padding: '6px 8px' }}>Cancel</button>
            </form>
          </div>
        ) : bill.isDraft && isAdmin ? (
          <h1
            style={{
              fontSize: fontSize.xxxl, fontWeight: fontWeight.bold, color: color.textPrimary, margin: '0 0 4px', fontFamily: "'Source Serif 4', serif",
            }}
          >
            <button
              type="button"
              aria-label="Edit title"
              onClick={() => { if (!demoLocked) setEditingDraftField('title') }}
              onMouseEnter={() => setHoveredDraftField('title')}
              onMouseLeave={() => setHoveredDraftField(null)}
              disabled={demoLocked}
              style={{
                display: 'block',
                width: '100%',
                margin: 0,
                background: 'none',
                border: 'none',
                font: 'inherit',
                color: 'inherit',
                textAlign: 'inherit',
                ...editableFieldBox(hoveredDraftField === 'title'),
                padding: '4px 8px',
                cursor: demoLocked ? 'not-allowed' : 'text',
                opacity: demoLocked ? 0.5 : 1,
              }}
            >
              {billDisplayTitle(bill) || bill.abstract}
            </button>
          </h1>
        ) : (
          // Some official titles list every section an omnibus bill amends and run to
          // thousands of characters, so the heading folds past TITLE_FOLD_LINES.
          <Fold
            as="h1"
            collapsed={{ lines: TITLE_FOLD_LINES }}
            style={{
              fontSize: fontSize.xxxl, fontWeight: fontWeight.bold, color: color.textPrimary, margin: 0, fontFamily: "'Source Serif 4', serif",
            }}
            wrapperStyle={{ margin: '0 0 4px' }}
          >
            {billDisplayTitle(bill) || bill.abstract}
          </Fold>
        )}
        {bill.abstract && bill.title && bill.abstract.trim().toLowerCase() !== bill.title.trim().toLowerCase() && (
          <AbstractText text={bill.abstract} />
        )}

        {/* Meta row 1: body · type · related bills · external link */}
        {(() => {
          const derivedBody = bill.body || (/^(HB?|AB?)\s/i.test(bill.billNumber) ? 'H' : /^SB?\s/i.test(bill.billNumber) ? 'S' : null)
          const bodyName = chamberLabel(derivedBody ?? undefined)
          const typeNoun = bill.billType === 'R' ? 'resolution'
            : bill.billType === 'CR' ? 'concurrent resolution'
            : bill.billType === 'JR' ? 'joint resolution'
            : (!bill.billType || bill.billType === 'B') ? 'bill'
            : bill.billType
          const bodyLabel = bodyName ? `${bodyName} ${typeNoun}` : null
          const typeLabel = null
          // One line for each kind, identical companions first, whatever labels the legislature used.
          // The header's "Grouped with" line already names the identical bills in the group, so
          // this line lists only the identical bills outside it.
          const groupIds = new Set((bill.groupBills ?? []).map(g => g.billId))
          const listedRelated = bill.relatedBillIds.filter(r => !(r.kind === 'identical' && r.route && groupIds.has(r.route.id)))
          const grouped = new Map<RelationshipKind, RelatedBill[]>()
          for (const kind of RELATIONSHIP_KINDS) {
            const ofKind = listedRelated.filter(r => (isRelationshipKind(r.kind) ? r.kind : 'related') === kind)
            if (ofKind.length > 0) grouped.set(kind, ofKind)
          }
          const placedExtras = placeExtras(bill.extras?.fields ?? [])
          const hasAny = bodyLabel || typeLabel || placedExtras.meta.length > 0 || placedExtras.detail.length > 0 || placedExtras.flags.length > 0 || (bill.calendar ?? []).some(e => e.kind === 'deadline') || listedRelated.length > 0 || bill.stateUrl || bill.stateLink || bill.legiscanUrl || (bill.subjects ?? []).length > 0
          if (!hasAny) return null

          // Collect all display items, then render with · separators only between items
          const metaItems: React.ReactNode[] = []
          const bodyLabelEl = !bodyLabel ? null : <span key="body" style={{ whiteSpace: 'nowrap' }}>{bodyLabel}</span>
          if (bodyLabelEl) metaItems.push(bodyLabelEl)
          // The provider's flags (an emergency bill, a constitutional amendment)
          // are plain meta text right after the body label, which keeps its own wording.
          for (const f of placedExtras.flags) metaItems.push(<ExtraFlagItem key={`flag-${f.key}`} field={f} />)
          // The bill's next deadline (an executive's time to act, a review
          // period ending, an act expiring), where it's hard to miss.
          const nextDeadline = (bill.calendar ?? []).filter(e => e.kind === 'deadline' && e.date >= todayIso())
            .sort((a, b) => a.date.localeCompare(b.date))[0]
          if (nextDeadline) {
            const what = nextDeadline.description || nextDeadline.type
            metaItems.push(
              <span key="deadline" data-testid="next-deadline" style={{ whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 4, color: color.textAmberDark, fontWeight: fontWeight.medium }}>
                <span className="material-symbols-outlined" aria-hidden="true" style={{ fontSize: fontSize.base }}>schedule</span>
                {what}: {safeDate(nextDeadline.date) ?? nextDeadline.date}
              </span>
            )
          }
          // The provider's own facts: a law number, who asked for the measure.
          for (const f of placedExtras.meta) metaItems.push(<ExtraMetaItem key={`extra-${f.key}`} field={f} />)
          if (typeLabel) metaItems.push(<span key="type" style={{ whiteSpace: 'nowrap' }}>{typeLabel}</span>)
          grouped.forEach((related, kind) => {
            const label = RELATIONSHIP_KIND_LABELS[kind]
            metaItems.push(
              <span key={kind} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                <span style={{ color: color.textMuted }}>{label}:</span>
                {related.map((r, i) => {
                  const isLast = i === related.length - 1
                  const billEl = r.route
                    ? (() => {
                        const to = billUrl({ state: r.route.state, sessionSlug: r.route.sessionSlug, billNumber: r.route.billNumber, id: r.route.id })
                        return <Link key={r.billId || i} to={to} className="blue-link">{r.billNumber}</Link>
                      })()
                    : <span key={r.billId || i}>{r.billNumber}</span>
                  return isLast ? billEl : (
                    <span key={r.billId || i} style={{ display: 'inline-flex', alignItems: 'center' }}>
                      {billEl}<span style={{ marginRight: 2 }}>,</span>
                    </span>
                  )
                })}
              </span>
            )
          })
          if ((bill.subjects ?? []).length > 0) metaItems.push(
            <SubjectsTrigger
              key="subjects"
              count={(bill.subjects ?? []).length}
              state={bill.state}
              open={subjectsOpen}
              panelId="bill-subjects-panel"
              onToggle={() => setSubjectsOpen(o => !o)}
            />,
          )
          if (bill.stateUrl || bill.stateLink || bill.legiscanUrl) metaItems.push(
            <span key="external-links" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              {(bill.stateUrl || bill.stateLink) && (
                <a href={bill.stateUrl ?? bill.stateLink!} target="_blank" rel="noreferrer" className="blue-link" style={{ fontSize: fontSize.sm }}>
                  {bill.state === 'US' ? 'Congress' : 'Legislature'} <ExternalLinkIcon size={12} />
                </a>
              )}
              {(bill.stateUrl || bill.stateLink) && bill.legiscanUrl && (
                <span style={{ color: color.borderStrong }}>·</span>
              )}
              {bill.legiscanUrl && (
                <a href={bill.legiscanUrl} target="_blank" rel="noreferrer" className="blue-link" style={{ fontSize: fontSize.sm }}>
                  LegiScan <ExternalLinkIcon size={12} />
                </a>
              )}
            </span>
          )

          const separated: React.ReactNode[] = []
          for (let i = 0; i < metaItems.length; i++) {
            if (i > 0) separated.push(<span key={`sep-${i}`} style={{ color: color.borderStrong, fontSize: fontSize.base }}>·</span>)
            separated.push(metaItems[i])
          }
          return (
            <>
              {separated.length > 0 && (
                <div style={{ fontSize: fontSize.sm, color: color.textSecondary, marginBottom: 6, display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                  {separated}
                </div>
              )}
              <ExtraDetailList fields={placedExtras.detail} />
            </>
          )
        })()}

        {(bill.subjects ?? []).length > 0 && (
          <SubjectsPanel
            id="bill-subjects-panel"
            subjects={bill.subjects ?? []}
            open={subjectsOpen}
            onSubjectClick={name =>
              navigate(billsListPath({ subject: [{ state: bill.state, name }] }))}
          />
        )}

        {/* Meta row 2: where the bill is in committee */}
        <CommitteeLine committee={bill.committee} referrals={bill.referrals ?? []} history={bill.history} lastAction={bill.lastAction} lastActionDate={bill.lastActionDate} linkToHistory={!!bill.lastAction} />

        {/* Meta row 3: sponsors */}
        {!bill.isDraft && (bill.sponsor || bill.coSponsors.length > 0) && (
          <SponsorsRow
            sponsor={bill.sponsor}
            sponsorUrl={bill.sponsorUrl ?? null}
            sponsorParty={bill.sponsorParty ?? null}
            coSponsors={bill.coSponsors}
            flashed={flashedSectionId === 'section-sponsors'}
          />
        )}

        {/* Draft: sponsor inline row for admins (shown even when bill.sponsor is null) */}
        {bill.isDraft && isAdmin && (
          <div style={{ fontSize: fontSize.sm, color: color.textSecondary, marginTop: 4, marginBottom: 0 }}>
            <span style={{ color: color.textMuted, marginRight: 4 }}>Sponsor(s):</span>
            {editingDraftField === 'sponsor' ? (
              <form
                onSubmit={async (e) => {
                  e.preventDefault()
                  if (demoLocked) return
                  const val = (e.currentTarget.elements.namedItem('draftSponsor') as HTMLInputElement).value.trim()
                  await apiFetch(`/bills/${bill.id}/draft`, { method: 'PATCH', body: JSON.stringify({ sponsor: val || null }) })
                  setBill(prev => prev ? { ...prev, sponsor: val || null } : prev)
                  setEditingDraftField(null)
                }}
                style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}
              >
                <input
                  name="draftSponsor"
                  defaultValue={bill.sponsor ?? ''}
                  // eslint-disable-next-line jsx-a11y/no-autofocus -- pre-existing: focus follows the user's own click/Enter into edit mode, out of scope for this task's focus-management redesign
                  autoFocus
                  placeholder="e.g. Rep. Jane Smith"
                  onKeyDown={e => { if (e.key === 'Escape') setEditingDraftField(null) }}
                  style={{
                    fontSize: fontSize.sm, border: `1px solid ${color.borderStrong}`, borderRadius: radius.md,
                    padding: '3px 7px', color: color.textPrimary, background: color.white, minWidth: 220,
                  }}
                />
                <button type="submit" style={{ fontSize: fontSize.sm, fontWeight: fontWeight.medium, ...primaryButtonColors(false), border: 'none', borderRadius: radius.md, padding: '4px 10px', cursor: 'pointer' }}>Save</button>
                <button type="button" onClick={() => setEditingDraftField(null)} style={{ fontSize: fontSize.sm, color: color.textMuted, background: 'none', border: 'none', cursor: 'pointer', padding: '4px 6px' }}>Cancel</button>
              </form>
            ) : (
              <button
                type="button"
                aria-label="Edit sponsor"
                onClick={() => { if (!demoLocked) setEditingDraftField('sponsor') }}
                onMouseEnter={() => setHoveredDraftField('sponsor')}
                onMouseLeave={() => setHoveredDraftField(null)}
                disabled={demoLocked}
                style={{
                  display: 'inline-block',
                  margin: 0,
                  background: 'none',
                  border: 'none',
                  font: 'inherit',
                  textAlign: 'left',
                  ...editableFieldBox(hoveredDraftField === 'sponsor'),
                  padding: '1px 6px',
                  cursor: demoLocked ? 'not-allowed' : 'text',
                  opacity: demoLocked ? 0.5 : 1,
                }}
              >
                {bill.sponsor ?? <span style={{ color: color.textMuted, fontStyle: 'italic' }}>None — click to add</span>}
              </button>
            )}
          </div>
        )}

        {/* Draft: bill number / year / state inline row for admins. Follows the sponsor
            editor above exactly — same hover affordance, save call, and optimistic
            update — but a collision comes back as a 409 from PATCH .../draft, so
            each form's submit is wrapped to surface the server's message inline
            rather than losing it to an uncaught rejection. */}
        {bill.isDraft && isAdmin && (
          <div style={{ fontSize: fontSize.sm, color: color.textSecondary, marginTop: 4, marginBottom: 0, display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'center' }}>
            {/* A div, not a span: while editing it holds the form and, on its own
                line below the form's buttons, the required message. (As a flex
                item it is blockified either way, so nothing else changes.) */}
            <div>
              {editingDraftField === 'billNumber' ? (
                <>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault()
                    if (demoLocked) return
                    const val = draftNumberEdit.trim()
                    if (!val) return
                    try {
                      const updated = await apiFetch<{ billNumber: string; year: number }>(`/bills/${bill.id}/draft`, { method: 'PATCH', body: JSON.stringify({ billNumber: val }) })
                      setBill(prev => prev ? { ...prev, billNumber: updated.billNumber } : prev)
                      setEditingDraftField(null)
                      setDraftFieldError(null)
                      // The canonical URL embeds the bill number on the
                      // number-prefixed route, same as the state editor below —
                      // rebuild it so the address bar doesn't keep naming the
                      // old number. (/bills/:id needs no fix: it carries no
                      // bill number and still resolves.)
                      const rebuilt = billUrl({ state: bill.state, sessionSlug: bill.sessionSlug, session: bill.session, billNumber: updated.billNumber, id: bill.id })
                      if (billNumberParam && rebuilt !== location.pathname) navigate(rebuilt, { replace: true })
                    } catch (err) {
                      setDraftFieldError(err instanceof ApiError ? err.message : 'Failed to save bill number.')
                    }
                  }}
                  style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}
                >
                  <span style={{ color: color.textMuted }}>Bill number:</span>
                  <input
                    name="draftBillNumber"
                    aria-label="Bill number"
                    aria-required="true"
                    {...draftNumberGate.fieldProps}
                    value={draftNumberEdit}
                    onChange={e => setDraftNumberEdit(e.target.value)}
                    // eslint-disable-next-line jsx-a11y/no-autofocus -- pre-existing pattern: focus follows the user's own click/Enter into edit mode, see the sponsor editor above
                    autoFocus
                    onKeyDown={e => {
                      // Ask the gate before the browser's implicit submission.
                      if (e.key === 'Enter' && draftNumberGate.refuse()) e.preventDefault()
                      if (e.key === 'Escape') closeDraftEditor()
                    }}
                    style={{
                      fontSize: fontSize.sm, border: `1px solid ${color.borderStrong}`, borderRadius: radius.md,
                      padding: '3px 7px', color: color.textPrimary, background: color.white, minWidth: 120,
                    }}
                  />
                  <button type="submit" {...draftNumberGate.buttonProps()} style={draftSaveStyle(draftNumberGate.disabled)}>Save</button>
                  <button type="button" onClick={closeDraftEditor} style={DRAFT_CANCEL_STYLE}>Cancel</button>
                </form>
                {/* Below the form's row, never in it: revealing it must not move Save. */}
                <MissingRequiredReason {...draftNumberGate.reasonProps} />
                </>
              ) : (
                // The label is folded into the button's own text (rather than a
                // preceding sibling, as the sponsor row above uses) so this
                // control's text never equals the bare billNumber shown in the
                // chip strip's BillBadge — getByText('HB 1')-style queries there
                // would otherwise match this element too.
                <button
                  type="button"
                  aria-label="Edit bill number"
                  onClick={() => { if (!demoLocked) { setDraftNumberEdit(bill.billNumber ?? ''); setEditingDraftField('billNumber'); setDraftFieldError(null); resetDraftNumberGate() } }}
                  onMouseEnter={() => setHoveredDraftField('billNumber')}
                  onMouseLeave={() => setHoveredDraftField(null)}
                  disabled={demoLocked}
                  style={{
                    display: 'inline-block',
                    margin: 0,
                    background: 'none',
                    border: 'none',
                    font: 'inherit',
                    color: 'inherit',
                    textAlign: 'left',
                    ...editableFieldBox(hoveredDraftField === 'billNumber'),
                    padding: '1px 6px',
                    cursor: demoLocked ? 'not-allowed' : 'text',
                    opacity: demoLocked ? 0.5 : 1,
                  }}
                >
                  {`Bill number: ${bill.billNumber}`}
                </button>
              )}
            </div>

            <span>
              {editingDraftField === 'year' ? (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault()
                    if (demoLocked) return
                    const val = Number(draftYearEdit)
                    if (!draftYearEdit || !Number.isInteger(val)) return
                    try {
                      const updated = await apiFetch<{ billNumber: string; year: number }>(`/bills/${bill.id}/draft`, { method: 'PATCH', body: JSON.stringify({ year: val }) })
                      const newSlug = String(updated.year)
                      setBill(prev => prev ? { ...prev, yearStart: updated.year, yearEnd: updated.year, sessionSlug: newSlug } : prev)
                      setEditingDraftField(null)
                      setDraftFieldError(null)
                      // For a draft, sessionSlug IS the year (see
                      // api/src/routes/billsApi/detail.ts), and the canonical
                      // URL embeds it — so a year save must update sessionSlug
                      // and rebuild the URL, same as the state editor below.
                      // (/bills/:id needs no fix: it carries no year and still
                      // resolves.)
                      const rebuilt = billUrl({ state: bill.state, sessionSlug: newSlug, session: bill.session, billNumber: bill.billNumber, id: bill.id })
                      if (slugParam && rebuilt !== location.pathname) navigate(rebuilt, { replace: true })
                    } catch (err) {
                      setDraftFieldError(err instanceof ApiError ? err.message : 'Failed to save year.')
                    }
                  }}
                  style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}
                >
                  <span style={{ color: color.textMuted }}>Year:</span>
                  {(() => {
                    // The held value must always be one of the options, and the
                    // current year must always be offerable.
                    const thisYear = new Date().getFullYear()
                    const base = Number(draftYearEdit) || thisYear
                    const years = [...new Set([base, base + 1, base + 2, thisYear])].sort((a, b) => a - b)
                    const yearOptions: PickerOption[] = years.map(y => ({ value: String(y), label: String(y) }))
                    return (
                      <Picker
                        mode="single"
                        value={draftYearEdit}
                        options={yearOptions}
                        onChange={v => { if (v != null) setDraftYearEdit(v) }}
                        ariaLabel="Year"
                        panelMinWidth={100}
                        trigger={({ toggle, open }) => (
                          <button
                            type="button"
                            aria-label="Year"
                            onClick={toggle}
                            // eslint-disable-next-line jsx-a11y/no-autofocus -- pre-existing pattern: focus follows the user's own click/Enter into edit mode, see the sponsor editor above
                            autoFocus
                            onKeyDown={e => { if (e.key === 'Escape') { setEditingDraftField(null); setDraftFieldError(null) } }}
                            style={{ ...pickerFieldTriggerStyle(), width: 'auto', minWidth: 90, fontSize: fontSize.sm, padding: '3px 7px', border: `1px solid ${color.borderStrong}` }}
                          >
                            <span>{draftYearEdit}</span>
                            <PickerFieldCaret open={open} />
                          </button>
                        )}
                      />
                    )
                  })()}
                  <button type="submit" style={{ fontSize: fontSize.sm, fontWeight: fontWeight.medium, ...primaryButtonColors(false), border: 'none', borderRadius: radius.md, padding: '4px 10px', cursor: 'pointer' }}>Save</button>
                  <button type="button" onClick={() => { setEditingDraftField(null); setDraftFieldError(null) }} style={{ fontSize: fontSize.sm, color: color.textMuted, background: 'none', border: 'none', cursor: 'pointer', padding: '4px 6px' }}>Cancel</button>
                </form>
              ) : (
                // Same fold-the-label-in reasoning as the bill-number button above:
                // this keeps the plain year value (e.g. "2026") from colliding
                // with a SessionChip or other page text that shows the bare year.
                <button
                  type="button"
                  aria-label="Edit year"
                  onClick={() => {
                    if (demoLocked) return
                    setDraftYearEdit(bill.yearStart != null ? String(bill.yearStart) : String(new Date().getFullYear()))
                    setEditingDraftField('year')
                    setDraftFieldError(null)
                  }}
                  onMouseEnter={() => setHoveredDraftField('year')}
                  onMouseLeave={() => setHoveredDraftField(null)}
                  disabled={demoLocked}
                  style={{
                    display: 'inline-block',
                    margin: 0,
                    background: 'none',
                    border: 'none',
                    font: 'inherit',
                    color: 'inherit',
                    textAlign: 'left',
                    ...editableFieldBox(hoveredDraftField === 'year'),
                    padding: '1px 6px',
                    cursor: demoLocked ? 'not-allowed' : 'text',
                    opacity: demoLocked ? 0.5 : 1,
                  }}
                >
                  {bill.yearStart != null
                    ? `Year: ${bill.yearStart}`
                    : <>Year: <span style={{ color: color.textMuted, fontStyle: 'italic' }}>None — click to add</span></>}
                </button>
              )}
            </span>

            {/* Only a multi-state tenant is offered this. A single-state
                tenant's drafts all sit in c.env.STATE and there is nothing to
                choose. Visibility is still decided by `tenantState`
                (GET /bills/draft-defaults), never by facets — facets only
                reports states that already have bills, so it cannot tell a
                single-state tenant from a multi-state one whose bills happen
                to sit in one state. The facets-derived list below only supplies
                the Picker's OPTIONS; it falls back to free text when facets
                yields nothing usable. */}
            {tenantState === null && (
              // A div for the same reason as the bill-number one above.
              <div>
                {editingDraftField === 'state' ? (
                  <>
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault()
                      if (demoLocked) return
                      const val = draftStateEdit.trim().toUpperCase()
                      if (!val) return
                      try {
                        const updated = await apiFetch<{ state: string }>(`/bills/${bill.id}/draft`, { method: 'PATCH', body: JSON.stringify({ state: val }) })
                        setBill(prev => prev ? { ...prev, state: updated.state } : prev)
                        setEditingDraftField(null)
                        setDraftFieldError(null)
                        // The canonical URL embeds the state, and nothing re-runs
                        // billDetailLoader after an in-page PATCH — so on the
                        // state-prefixed route the address bar would keep naming
                        // the old state. Replace it with the rebuilt URL rather
                        // than let it lie. (/bills/:id needs no fix: it carries
                        // no state and still resolves.)
                        const rebuilt = billUrl({ state: updated.state, sessionSlug: bill.sessionSlug, session: bill.session, billNumber: bill.billNumber, id: bill.id })
                        if (stateParam && rebuilt !== location.pathname) navigate(rebuilt, { replace: true })
                      } catch (err) {
                        setDraftFieldError(err instanceof ApiError ? err.message : 'Failed to save state.')
                      }
                    }}
                    style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}
                  >
                    <span style={{ color: color.textMuted }}>State:</span>
                    {(!statesResolved || (knownStates?.length ?? 0) > 0) ? (
                      <Picker
                        mode="single"
                        value={draftStateEdit || null}
                        // The bill's own state is unioned in so the Picker can
                        // always round-trip its current value. Facets counts
                        // drafts (the drafts predicate is only applied when the
                        // Drafts filter is active), so the draft normally counts
                        // itself and this is a no-op — but if facets is ever
                        // scoped away from drafts, the alternative is a trigger
                        // showing a state with no matching radio to re-select.
                        options={[...new Set([...(knownStates ?? []), bill.state].filter(Boolean))]
                          .sort()
                          .map(s => ({ value: s, label: s }))}
                        emptyOption={{ label: 'Select a state…' }}
                        onChange={v => setDraftStateEdit(v ?? '')}
                        ariaLabel="State"
                        trigger={({ toggle, open }) => (
                          <button
                            type="button"
                            aria-label={requiredName('State')}
                            onClick={toggle}
                            // eslint-disable-next-line jsx-a11y/no-autofocus -- pre-existing pattern: focus follows the user's own click/Enter into edit mode, see the sponsor editor above
                            autoFocus
                            onKeyDown={e => { if (e.key === 'Escape') closeDraftEditor() }}
                            style={{ ...pickerFieldTriggerStyle(), width: 'auto', minWidth: 70, fontSize: fontSize.sm, padding: '3px 7px', border: `1px solid ${color.borderStrong}` }}
                          >
                            <span>{draftStateEdit || 'Select a state…'}</span>
                            <PickerFieldCaret open={open} />
                          </button>
                        )}
                      />
                    ) : (
                      <input
                        name="draftState"
                        aria-label="State"
                        aria-required="true"
                        {...draftStateGate.fieldProps}
                        value={draftStateEdit}
                        placeholder="UT"
                        maxLength={2}
                        onChange={e => setDraftStateEdit(e.target.value.toUpperCase())}
                        // eslint-disable-next-line jsx-a11y/no-autofocus -- pre-existing pattern: focus follows the user's own click/Enter into edit mode, see the sponsor editor above
                        autoFocus
                        onKeyDown={e => {
                          // Ask the gate before the browser's implicit submission.
                          if (e.key === 'Enter' && draftStateGate.refuse()) e.preventDefault()
                          if (e.key === 'Escape') closeDraftEditor()
                        }}
                        style={{
                          fontSize: fontSize.sm, border: `1px solid ${color.borderStrong}`, borderRadius: radius.md,
                          padding: '3px 7px', color: color.textPrimary, background: color.white, minWidth: 60,
                        }}
                      />
                    )}
                    <button type="submit" {...draftStateGate.buttonProps()} style={draftSaveStyle(draftStateGate.disabled)}>Save</button>
                    <button type="button" onClick={closeDraftEditor} style={DRAFT_CANCEL_STYLE}>Cancel</button>
                  </form>
                  {/* Below the form's row, never in it: revealing it must not move Save. */}
                  <MissingRequiredReason {...draftStateGate.reasonProps} />
                  </>
                ) : (
                  // Same fold-the-label-in reasoning as the two buttons above:
                  // a bare "UT" would collide with the state shown in the chip
                  // strip and anywhere else the page prints a postal code.
                  <button
                    type="button"
                    aria-label="Edit state"
                    onClick={() => {
                      if (demoLocked) return
                      setDraftStateEdit(bill.state ?? '')
                      setEditingDraftField('state')
                      setDraftFieldError(null)
                      resetDraftStateGate()
                    }}
                    onMouseEnter={() => setHoveredDraftField('state')}
                    onMouseLeave={() => setHoveredDraftField(null)}
                    disabled={demoLocked}
                    style={{
                      display: 'inline-block',
                      margin: 0,
                      background: 'none',
                      border: 'none',
                      font: 'inherit',
                      color: 'inherit',
                      textAlign: 'left',
                      ...editableFieldBox(hoveredDraftField === 'state'),
                      padding: '1px 6px',
                      cursor: demoLocked ? 'not-allowed' : 'text',
                      opacity: demoLocked ? 0.5 : 1,
                    }}
                  >
                    {bill.state
                      ? `State: ${bill.state}`
                      : <>State: <span style={{ color: color.textMuted, fontStyle: 'italic' }}>None — click to add</span></>}
                  </button>
                )}
              </div>
            )}

            {draftFieldError && (
              <span style={{ fontSize: fontSize.sm, color: color.textErrorRed }}>{draftFieldError}</span>
            )}
          </div>
        )}

        {/* No-AI section: shown for stubs (not tracked), tracked bills with no text,
            and tracked bills where AI permanently failed (e.g. PDF too long).
            Drafts skip this section entirely — they have their own summary/text blocks below.

            The `!hasAnalysis` half of the gate is what actually keeps two progress boxes
            off the page. This section and the AI section below are disjoint only because
            the pipeline writes ai_processed_at and the analysis fields in one statement;
            any row that breaks that (a hand-edited DB, a bad seed, a future partial write)
            would otherwise satisfy both gates and render both boxes. Checking hasAnalysis
            here makes the invariant enforced rather than merely assumed. */}
        {/* The outcome of a run that left the page with no analysis to show it beside, such as a
            group that split under it. With an analysis, the AI summary box carries it. */}
        {!bill.isDraft && !hasAnalysis && regenerateNotice && (
          <div role="status" style={{ fontSize: fontSize.sm, color: color.textSlate, marginTop: 14, padding: '10px 14px', background: color.surfaceSubtle, border: `1px solid ${color.borderDefault}`, borderRadius: radius.md }}>
            {regenerateNotice}
          </div>
        )}
        {!bill.isDraft && !bill.aiProcessedAt && !hasAnalysis && (() => {
          const isLightweight = bill.matchType === null

          const textConfirmed = bill.textStatus === 'in_r2' || bill.textStatus === 'available'
          // Stuck state: a tracked bill (keyword/manual) with text present but no AI and no
          // permanent skip. Normally transient (AI runs automatically just after text arrives),
          // persistent only when a path set match_type without queueing AI. Surface a repair
          // affordance to admins; members keep seeing nothing (unchanged behavior).
          const isStuck = !isLightweight && textConfirmed && !bill.aiSkipReason
          if (isStuck && !isAdmin) return null

          const message = getNoAnalysisMessage({ matchType: bill.matchType, fullyIngested: bill.fullyIngested, textStatus: bill.textStatus, aiSkipReason: bill.aiSkipReason })

          // Admins can kick off AI for an unanalyzed bill — either promoting an untracked bill
          // or repairing a stuck tracked bill. Both go through handlePromote → promote-bill
          // (idempotent on match_type, re-runs AI via forceAI).
          const canRunAnalysis = isAdmin && (isLightweight || isStuck)
          const generateDisabled = promoting || pendingPromote || demoLocked
          const hasAdminContent = canRunAnalysis && (pendingPromote || !generateDisabled || !!promoteError || !!promoteOutcomeMsg)

          const inner = (
            <>
              <p style={{ fontSize: fontSize.base, color: color.textSlate, margin: (isAdmin && hasAdminContent) ? '0 0 10px 0' : 0, lineHeight: 1.5, ...(pendingPromote ? DIMMED_WHILE_RUNNING : {}) }}>
                {message}
              </p>
              {canRunAnalysis && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      onClick={handlePromote}
                      disabled={generateDisabled}
                      style={{
                        ...primaryButtonColors(generateDisabled),
                        border: 'none',
                        borderRadius: radius.md,
                        padding: '8px 14px',
                        cursor: generateDisabled ? 'not-allowed' : 'pointer',
                        fontSize: fontSize.sm,
                        fontWeight: fontWeight.medium,
                        lineHeight: 1.4,
                        ...(pendingPromote ? DIMMED_WHILE_RUNNING : {}),
                      }}
                    >
                      {promoting ? 'Queueing…' : 'Run analysis'}
                    </button>
                    {pendingPromote && <AnalysisProgressChip label="Analyzing…" />}
                    {isLightweight && !pendingPromote && (
                      <>
                        <span style={{ color: color.textMuted, fontSize: fontSize.sm }}>OR</span>
                        <Link to="/admin/config" className="blue-link" style={{ fontSize: fontSize.sm }}>
                          Adjust keywords to capture bills like this.
                        </Link>
                      </>
                    )}
                  </div>
                </div>
              )}
            </>
          )

          if (isLightweight || isStuck) {
            return (
              <AnalysisBox running={pendingPromote} hatched error={promoteError ?? promoteOutcomeMsg}>
                {inner}
              </AnalysisBox>
            )
          }

          return (
            <div style={{
              background: color.surfaceSubtle,
              border: `1px solid ${color.borderDefault}`,
              borderRadius: radius.md,
              padding: '12px 16px',
              marginTop: 14,
              marginBottom: 0,
            }}>
              {inner}
            </div>
          )
        })()}

        {/* Pinned custom fields — rendered above AI summary when any pinned field has a value */}
        {(() => {
          const pinnedWithValues = customFieldDefs
            .filter(f => f.pinned && f.type === 'text' && bill.customFieldValues[f.id])
            .sort((a, b) => a.displayOrder - b.displayOrder)
          if (pinnedWithValues.length === 0) return null
          return (
            <div style={{
              background: color.white,
              borderTop: `3px solid ${color.accentBlue}`,
              borderLeft: `1px solid ${color.borderDefault}`,
              borderRight: `1px solid ${color.borderDefault}`,
              borderBottom: `1px solid ${color.borderDefault}`,
              borderRadius: '0 0 6px 6px',
              padding: '12px 16px',
              marginTop: 14,
            }}>
              {pinnedWithValues.map((field, i) => {
                const entry = bill.customFieldValues[field.id]
                const isEditing = isAdmin && editingPinnedFieldId === field.id
                return (
                  <div key={field.id}>
                    {i > 0 && <hr style={{ border: 'none', borderTop: `1px solid ${color.borderDefault}`, margin: '12px 0' }} />}
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                        <span style={SECTION_LABEL}>
                          {field.name}
                        </span>
                        <span
                          className="material-symbols-outlined"
                          style={{ fontSize: fontSize.sm, color: color.accentBlue, fontVariationSettings: "'FILL' 1", lineHeight: 1, transform: 'rotate(45deg)', display: 'inline-block' }}
                        >
                          keep
                        </span>
                      </div>
                    </div>
                    {isEditing ? (
                      <RichTextEditor
                        enableMentions={false}
                        allowEmpty
                        initialContent={entry.value}
                        submitLabel="Save"
                        // eslint-disable-next-line jsx-a11y/no-autofocus -- pre-existing: focus follows the user's own click/Enter into edit mode, out of scope for this task's focus-management redesign
                        autoFocus
                        onSubmit={async (html) => {
                          const value = html.replace(/<[^>]*>/g, '').trim() ? html : null
                          await apiFetch(`/bills/${bill.id}/custom-fields`, {
                            method: 'PUT',
                            body: JSON.stringify({ [field.id]: value }),
                          })
                          setBill(prev => {
                            if (!prev) return prev
                            const newValues = { ...prev.customFieldValues }
                            if (value === null) {
                              delete newValues[field.id]
                            } else {
                              newValues[field.id] = { value, setBy: 'You', updatedAt: displayNowIso() }
                            }
                            return { ...prev, customFieldValues: newValues }
                          })
                          setEditingPinnedFieldId(null)
                        }}
                        onCancel={() => setEditingPinnedFieldId(null)}
                      />
                    ) : (
                      <>
                        {isAdmin ? (
                          <button
                            type="button"
                            aria-label={`Edit ${field.name}`}
                            onClick={e => {
                              // A link in the value opens the link; it shouldn't also open the editor.
                              if ((e.target as Element).closest('a')) return
                              setEditingPinnedFieldId(field.id)
                            }}
                            onMouseEnter={() => setHoveredPinnedFieldId(field.id)}
                            onMouseLeave={() => setHoveredPinnedFieldId(null)}
                            style={{
                              display: 'block',
                              width: '100%',
                              margin: 0,
                              font: 'inherit',
                              textAlign: 'left',
                              border: `1px solid ${hoveredPinnedFieldId === field.id ? color.borderStrong : color.borderDefault}`,
                              borderRadius: radius.md,
                              padding: '6px 8px',
                              background: hoveredPinnedFieldId === field.id ? color.surfaceMuted : color.white,
                              transition: 'border-color 0.15s, background 0.15s',
                              cursor: 'text',
                            }}
                          >
                            <CommentContent content={entry.value} fontSize={14} />
                          </button>
                        ) : (
                          <div>
                            <CommentContent content={entry.value} fontSize={14} />
                          </div>
                        )}
                        <div
                          title={absoluteTime(entry.updatedAt)}
                          style={{ fontSize: fontSize.xs, color: color.textMuted, marginTop: 4, cursor: 'default' }}
                        >
                          Set by {entry.setBy ?? 'Unknown'} · {relativeTime(entry.updatedAt)}
                        </div>
                      </>
                    )}
                  </div>
                )
              })}
            </div>
          )
        })()}

        {/* AI summary / tags / relevance — shown when there is content to display (not for drafts) */}
        {!bill.isDraft && hasAnalysis && (
          <AnalysisBox running={regenerating} error={regenerateError} notice={regenerateNotice} tourAnchor="bill-summary">
            {/* Hoisted out of the summary block on purpose: hasAnalysis is also
                satisfied by tags or a relevance score alone, and nesting the chip
                under bill.tenantSummary left those bills animating and dimmed with
                no chip and no role="status" announcement at all. */}
            {regenerating && (
              <div style={{ marginBottom: 8 }}>
                <AnalysisProgressChip label={regenerateOtherBill ? `Regenerating ${regenerateOtherBill}…` : 'Regenerating…'} />
              </div>
            )}
            {bill.tenantSummary && (
              <div style={{ marginBottom: bill.tags.length > 0 ? 10 : 0 }}>
                {/* One line on a desktop. On a phone mobile.css puts the label and the relevance score on the first
                    row and "based on" with its chips on the second, by class name. */}
                <div className="ai-summary-header" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 6 }}>
                  <div className="ai-summary-header-left" style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span style={SECTION_LABEL}>
                      AI Summary
                    </span>
                    {/* Hidden while a run is in flight: the doc it points at is the
                        previous run's input, so it would be stale mid-regenerate. */}
                    {!regenerating && (analysisText || borrowedFrom) && (
                          <span className="ai-summary-based-on" style={{ display: 'contents' }}>
                            <span style={{ fontSize: fontSize.sm, fontWeight: fontWeight.semibold, color: color.textMuted, letterSpacing: '0.06em', textTransform: 'uppercase' as const }}>
                              <span className="ai-summary-dot" style={{ marginRight: 6, marginLeft: 2 }}>·</span>based on
                            </span>
                            {/* A summary from another bill in the group names that bill (#712). Its chip is that bill's version, never the page bill's. */}
                            {borrowedFrom && (
                              <CompanionBadge billId={borrowedFrom.billId} billNumber={borrowedFrom.billNumber} groupBills={bill.groupBills} sentence={companionSentence('summary', borrowedFrom.billNumber)} />
                            )}
                            {analysisText && (
                              <BillTextChip
                                type={analysisText.type}
                                date={analysisText.date}
                                onClick={() => {
                                  setShowBillText(true)
                                  if (analysisTextIsOwn || analysisTextInGroupTexts) {
                                    // Selected in its own bill's row (#712).
                                    setRequestedDocId(analysisText.docId)
                                    later('requestedDocId', () => setRequestedDocId(null), 100)
                                  } else {
                                    setRequestBillId(bill.id)
                                    setDocRequest({
                                      key: ++passageKeyRef.current,
                                      billId: bill.analysisBillId!,
                                      billNumber: bill.analysisBillNumber ?? null,
                                      document: analysisText,
                                    })
                                  }
                                }}
                                title="Show this bill text version"
                              />
                            )}
                          </span>
                        )}
                  </div>
                  <div className="ai-summary-header-right" style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0, ...(regenerating ? DIMMED_WHILE_RUNNING : {}) }}>
                    {bill.relevanceScore != null && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        {/* The full label names the org ("Alliance relevance"). A phone has no room for it beside
                            "AI Summary", so mobile.css swaps in the short one there. */}
                        <span style={SECTION_LABEL}>
                          <span className="relevance-label-full">{orgRelevanceLabel(config?.orgNoun ?? DEFAULT_ORG_NOUN)}</span>
                          <span className="relevance-label-short">Relevance</span>
                        </span>
                        <RelevanceChip score={bill.relevanceScore} onClick={() => navigate(billsListPath({ minRelevance: bill.relevanceScore }))} />
                      </div>
                    )}
                    <InfoTooltip
                      text="Summary, tags, and relevance score are generated by AI based on instructions provided by admins. AI can make mistakes."
                      maxWidth={260}
                    />
                  </div>
                </div>
                <div style={regenerating ? DIMMED_WHILE_RUNNING : undefined}>
                <MarkdownSummary fontSize={fontSize.base} color={color.textSlate} lineHeight={1.5} claimLinks={summaryClaimLinks} onClaimActivate={openClaim}>
                  {bill.tenantSummary}
                </MarkdownSummary>
                </div>
              </div>
            )}
            {!bill.tenantSummary && bill.relevanceScore != null && (
              <div style={{ display: 'flex', justifyContent: 'flex-end', ...(regenerating ? DIMMED_WHILE_RUNNING : {}) }}>
                <RelevanceChip score={bill.relevanceScore} showLabel onClick={() => navigate(billsListPath({ minRelevance: bill.relevanceScore }))} />
              </div>
            )}
            {bill.tags.length > 0 && (
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, marginTop: bill.tenantSummary || bill.abstract ? 10 : 0, ...(regenerating ? DIMMED_WHILE_RUNNING : {}) }}>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', flex: 1, minWidth: 0 }}>
                  {bill.tags.map((tag) => (
                    <button
                      key={tag}
                      onClick={() => navigate(billsListPath({ tag: [tag] }))}
                      onMouseEnter={() => setHoveredTag(tag)}
                      onMouseLeave={() => setHoveredTag(null)}
                      style={hoveredTag === tag ? TAG_CHIP_HOVERED : TAG_CHIP}
                    >
                      {tag}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </AnalysisBox>
        )}

        {/* Draft summary + bill text — draft-only blocks replacing AI section */}
        {bill.isDraft && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14, marginTop: 14 }}>

            {/* Draft summary */}
            <div style={{ background: color.surfaceSubtle, border: `1px solid ${color.borderDefault}`, borderRadius: radius.md, padding: '12px 16px' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                <span style={SECTION_LABEL}>Summary</span>
              </div>
              {isAdmin && editingDraftField === 'summary' ? (
                <RichTextEditor
                  enableMentions={false}
                  allowEmpty
                  initialContent={bill.tenantSummary ?? ''}
                  submitLabel="Save"
                  // eslint-disable-next-line jsx-a11y/no-autofocus -- pre-existing: focus follows the user's own click/Enter into edit mode, out of scope for this task's focus-management redesign
                  autoFocus
                  disabled={demoLocked}
                  onSubmit={async (html) => {
                    const value = html.replace(/<[^>]*>/g, '').trim() ? html : null
                    await apiFetch(`/bills/${bill.id}/draft`, { method: 'PATCH', body: JSON.stringify({ summary: value }) })
                    setBill(prev => prev ? { ...prev, tenantSummary: value } : prev)
                    setEditingDraftField(null)
                  }}
                  onCancel={() => setEditingDraftField(null)}
                />
              ) : isAdmin ? (
                <button
                  type="button"
                  aria-label="Edit summary"
                  onClick={() => { if (!demoLocked) setEditingDraftField('summary') }}
                  onMouseEnter={() => setHoveredDraftField('summary')}
                  onMouseLeave={() => setHoveredDraftField(null)}
                  disabled={demoLocked}
                  style={{
                    display: 'block',
                    width: '100%',
                    margin: 0,
                    background: 'none',
                    border: 'none',
                    font: 'inherit',
                    textAlign: 'left',
                    ...editableFieldBox(hoveredDraftField === 'summary'),
                    padding: '6px 8px',
                    minHeight: 40,
                    cursor: demoLocked ? 'not-allowed' : 'text',
                    opacity: demoLocked ? 0.5 : 1,
                  }}
                >
                  {bill.tenantSummary
                    ? <CommentContent content={bill.tenantSummary} fontSize={14} />
                    : <span style={{ color: color.textMuted, fontStyle: 'italic', fontSize: fontSize.base }}>No summary — click to add</span>
                  }
                </button>
              ) : (
                <div>
                  {bill.tenantSummary
                    ? <CommentContent content={bill.tenantSummary} fontSize={14} />
                    : <span style={{ color: color.textMuted, fontStyle: 'italic', fontSize: fontSize.base }}>No summary.</span>
                  }
                </div>
              )}
            </div>

            {/* Draft bill text */}
            <div style={{ background: color.surfaceSubtle, border: `1px solid ${color.borderDefault}`, borderRadius: radius.md, padding: '12px 16px' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                <span style={SECTION_LABEL}>Bill Text</span>
              </div>
              {isAdmin && editingDraftField === 'text' ? (
                <RichTextEditor
                  enableMentions={false}
                  allowEmpty
                  initialContent={bill.draftText ?? ''}
                  submitLabel="Save"
                  // eslint-disable-next-line jsx-a11y/no-autofocus -- pre-existing: focus follows the user's own click/Enter into edit mode, out of scope for this task's focus-management redesign
                  autoFocus
                  disabled={demoLocked}
                  onSubmit={async (html) => {
                    const value = html.replace(/<[^>]*>/g, '').trim() ? html : null
                    await apiFetch(`/bills/${bill.id}/draft`, { method: 'PATCH', body: JSON.stringify({ text: value }) })
                    setBill(prev => prev ? { ...prev, draftText: value } : prev)
                    setEditingDraftField(null)
                  }}
                  onCancel={() => setEditingDraftField(null)}
                />
              ) : isAdmin ? (
                <button
                  type="button"
                  aria-label="Edit bill text"
                  onClick={() => { if (!demoLocked) setEditingDraftField('text') }}
                  onMouseEnter={() => setHoveredDraftField('text')}
                  onMouseLeave={() => setHoveredDraftField(null)}
                  disabled={demoLocked}
                  style={{
                    display: 'block',
                    width: '100%',
                    margin: 0,
                    background: 'none',
                    border: 'none',
                    font: 'inherit',
                    textAlign: 'left',
                    ...editableFieldBox(hoveredDraftField === 'text'),
                    padding: '6px 8px',
                    minHeight: 40,
                    cursor: demoLocked ? 'not-allowed' : 'text',
                    opacity: demoLocked ? 0.5 : 1,
                  }}
                >
                  {bill.draftText
                    ? <CommentContent content={bill.draftText} fontSize={14} />
                    : <span style={{ color: color.textMuted, fontStyle: 'italic', fontSize: fontSize.base }}>No bill text — click to add</span>
                  }
                </button>
              ) : (
                <div>
                  {bill.draftText
                    ? <CommentContent content={bill.draftText} fontSize={14} />
                    : <span style={{ color: color.textMuted, fontStyle: 'italic', fontSize: fontSize.base }}>No bill text.</span>
                  }
                </div>
              )}
            </div>

          </div>
        )}

        {/* Bill text collapsible */}
        {!bill.isDraft && hasBillText && (
          <CollapsibleSection
            label="Bill texts"
            count={groupVersionCount > 0 ? groupVersionCount : bill.texts.length > 0 ? bill.texts.length : 1}
            open={showBillText}
            onToggle={() => setShowBillText(v => !v)}
          >
            <BillTextPanel key={bill.id} billId={bill.id} texts={bill.texts ?? []} groupTexts={bill.groupTexts} groupBadges={(bill.groupBills ?? []).length > 1} externalOpen={showBillText} requestedDocId={requestedDocId} requestedDocument={shownDocRequest} passage={shownPassage} onTextLoaded={handleTextLoaded} onVersionShown={handleVersionShown} />
          </CollapsibleSection>
        )}

        {/* Amendments collapsible */}
        {hasAmendments && (() => {
          const amendments = [...amendmentRows]
            .sort((a, b) => (effectiveItemDate(b.row) ?? '').localeCompare(effectiveItemDate(a.row) ?? ''))
          return (
            <CollapsibleSection
              id="section-amendments"
              label="Amendments"
              count={amendments.length}
              open={showAmendments}
              onToggle={() => setShowAmendments(v => !v)}
              hasPrev={hasBillText}
              flashed={flashedSectionId === 'section-amendments'}
              openHint={<span style={{ fontSize: fontSize.xs, color: color.textMuted, fontWeight: fontWeight.normal, letterSpacing: 0, textTransform: 'none' as const }}>most recent first</span>}
            >
              {amendments.map(({ row: a, billNumber, billId }, i) => (
                <div key={`a-${billNumber ?? ''}-${a.amendmentId}`} data-testid="amendment-row" className="amendment-row" style={{ display: 'flex', gap: 12, fontSize: fontSize.sm, padding: '6px 0 6px 8px', borderTop: i > 0 ? `1px solid ${color.surfaceMuted}` : undefined, alignItems: 'flex-start' }}>
                  <div className="amendment-row-date" style={{ color: color.textMuted, whiteSpace: 'nowrap', minWidth: 80 }}>
                    <ItemDateText item={a} />
                  </div>
                  {billNumber !== null && (
                    <span data-testid="amendment-badge" className="amendment-row-badge" style={{ flexShrink: 0, width: badgeWidth }}>
                      {billId && <CompanionBadge billId={billId} billNumber={billNumber} groupBills={bill.groupBills} sentence={companionSentence('amendment', billNumber)} />}
                    </span>
                  )}
                  <span style={{ fontSize: fontSize.xs, fontWeight: fontWeight.bold, padding: '1px 5px', borderRadius: radius.sm, alignSelf: 'flex-start', whiteSpace: 'nowrap', flexShrink: 0, ...(a.adopted ? { color: color.textSuccessDark, background: color.bgSuccessChip } : { color: color.textSlate500, background: color.surfaceMuted }) }}>
                    AMENDMENT{a.adopted ? ' ✓' : ''}
                  </span>
                  <a href={a.stateLink ?? a.url ?? '#'} target="_blank" rel="noreferrer" style={{ color: color.linkBlue, textDecoration: 'none', fontWeight: fontWeight.normal }}>
                    {a.description || a.title}<ExternalLinkIcon />
                  </a>
                </div>
              ))}
            </CollapsibleSection>
          )
        })()}

        {/* Actions collapsible */}
        {hasActions && (() => {
          // On a grouped page the panel reads across the group (#1156): the group's actions, each tagged with its bill.
          const group = bill.groupActions && bill.groupActionSources
            ? { pageBillId: bill.id, actions: bill.groupActions, sources: bill.groupActionSources, votes: bill.groupSupplements?.votes }
            : undefined
          const actionCount = (group
            ? groupActionRowCount(group)
            : bill.history.length + (syntheticLatestAction(bill.history, bill.lastAction, bill.lastActionDate) ? 1 : 0))
            + (bill.voteSummary?.length ?? 0) + (bill.groupSupplements?.votes.length ?? 0)
          return (
            <CollapsibleSection
              id="section-actions"
              label="Actions"
              count={actionCount > 0 ? actionCount : undefined}
              open={showActions}
              onToggle={() => setShowActions(v => !v)}
              hasPrev={hasBillText || hasAmendments}
              flashed={flashedSectionId === 'section-actions'}
              openHint={<span style={{ fontSize: fontSize.xs, color: color.textMuted, fontWeight: fontWeight.normal, letterSpacing: 0, textTransform: 'none' as const }}>most recent first</span>}
              closedSummary={
                <span style={{ fontSize: fontSize.sm, color: color.textSecondary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>
                  <span style={{ color: color.textMuted, marginRight: 6 }}>Last action:</span>
                  {bill.lastActionDate && <>{bill.lastActionDate}<span style={{ color: color.borderStrong, margin: '0 5px', fontSize: fontSize.base }}>·</span></>}
                  {bill.lastAction && (/^\d{2}\/\d{2}\/\d{4} /.test(bill.lastAction) ? bill.lastAction.slice(11) : bill.lastAction)}
                </span>
              }
            >
              <LegislativeHistory entries={bill.history} votes={bill.voteSummary ?? []} lastAction={bill.lastAction} lastActionDate={bill.lastActionDate} defaultOpen hideHeader group={group} badgeWidth={badgeWidth} groupBills={bill.groupBills} />
            </CollapsibleSection>
          )
        })()}

        {/* Hearings collapsible */}
        {hearingRows.length > 0 && (() => {
          const today = todayIso()
          const hasDeadlines = hearingRows.some(r => r.row.kind === 'deadline')
          return (
            <CollapsibleSection
              id="section-hearings"
              label={hasDeadlines ? 'Hearings and deadlines' : 'Hearings'}
              count={hearingRows.length}
              open={showHearings}
              onToggle={() => setShowHearings(v => !v)}
              hasPrev={hasBillText || hasAmendments || hasActions}
              flashed={flashedSectionId === 'section-hearings'}
              openHint={<span style={{ fontSize: fontSize.xs, color: color.textMuted, fontWeight: fontWeight.normal, letterSpacing: 0, textTransform: 'none' as const }}>most recent first</span>}
            >
              {[...hearingRows].sort((a, b) => b.row.date.localeCompare(a.row.date)).map(({ row: entry, billNumber, billId }, i) => {
                const isPast = entry.date < today
                // All hearings share the navy identity — the same navy as the
                // bill-number badge and the calendar/feed gavel — so a hearing
                // reads the same everywhere. Chamber (Senate / House) is carried
                // by the label text, not colour. A deadline takes the calendar's
                // amber deadline identity instead.
                const isDeadline = entry.kind === 'deadline'
                const chipColor = isDeadline
                  ? { color: color.textAmberDark, background: color.bgAmberPriority }
                  : { color: color.billBadgeNavy, background: color.bgInfo }
                return (
                  <TabularRow
                    key={`${billNumber ?? ''}-${entry.eventHash || `hearing-${i}`}`}
                    badge={billNumber === null ? undefined : billId ? <CompanionBadge billId={billId} billNumber={billNumber} groupBills={bill.groupBills} sentence={companionSentence(entry.kind === 'deadline' ? 'deadline' : 'hearing', billNumber)} /> : null}
                    badgeWidth={badgeWidth}
                    showTopBorder={i > 0}
                    opacity={isPast ? 0.5 : 1}
                    date={
                      <>
                        <div style={{ whiteSpace: 'nowrap' }}>{safeDate(entry.date) ?? '—'}</div>
                        {safeTime(entry.time) && <div style={{ fontSize: fontSize.xs, marginTop: 1 }}>{entry.time}</div>}
                      </>
                    }
                    chip={
                      <span style={{ fontSize: fontSize.xs, fontWeight: fontWeight.bold, padding: '1px 5px', borderRadius: radius.sm, whiteSpace: 'nowrap', ...chipColor }}>
                        {entry.type.toUpperCase()}
                      </span>
                    }
                    content={
                      <div style={{ color: color.textSlate }}>
                        <div style={{ fontWeight: fontWeight.medium, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                          {entry.description || entry.type}
                        </div>
                        {entry.location && <div style={{ color: color.textSecondary, fontSize: fontSize.xs, marginTop: 1 }}>{entry.location}</div>}
                      </div>
                    }
                  />
                )
              })}
            </CollapsibleSection>
          )
        })()}

        {/* Documents collapsible (supplements only) */}
        {hasDocuments && (() => {
          const suppChipStyle = (typeId: number): React.CSSProperties => {
            switch (typeId) {
              case 1: case 3: return { color: color.textSuccessDark, background: color.bgSuccessChip }  // Fiscal Note
              case 2: return { color: color.tagTextBlue, background: color.bgBlueChip }                 // Analysis
              case 4: return { color: color.brandViolet, background: color.bgVioletSoft }                // Vote Image
              case 5: return { color: color.textAmberDark, background: color.bgAmberPriority }           // Local Mandate
              case 6: return { color: color.textDanger, background: color.bgRedPriority }            // Corrections Impact
              case 8: return { color: color.textDanger, background: color.bgRedPriority }            // Veto Letter
              default: return { color: color.textSlate500, background: color.surfaceMuted }              // Misc
            }
          }
          const supps = [...documentRows]
            .sort((a, b) => (effectiveItemDate(b.row) ?? '').localeCompare(effectiveItemDate(a.row) ?? ''))
          return (
            <CollapsibleSection
              id="section-documents"
              label="Documents"
              count={supps.length}
              open={showDocuments}
              onToggle={() => setShowDocuments(v => !v)}
              hasPrev={hasBillText || hasAmendments || hasActions || hasHearings}
              flashed={flashedSectionId === 'section-documents'}
              openHint={<span style={{ fontSize: fontSize.xs, color: color.textMuted, fontWeight: fontWeight.normal, letterSpacing: 0, textTransform: 'none' as const }}>most recent first</span>}
            >
              {supps.map(({ row: s, billNumber, billId }, i) => (
                <TabularRow
                  key={`s-${billNumber ?? ''}-${s.supplementId}`}
                  badge={billNumber === null ? undefined : billId ? <CompanionBadge billId={billId} billNumber={billNumber} groupBills={bill.groupBills} sentence={companionSentence('document', billNumber)} /> : null}
                  badgeWidth={badgeWidth}
                  showTopBorder={i > 0}
                  date={<span style={{ whiteSpace: 'nowrap' }}><ItemDateText item={s} /></span>}
                  chip={
                    <span style={{ fontSize: fontSize.xs, fontWeight: fontWeight.bold, padding: '1px 5px', borderRadius: radius.sm, whiteSpace: 'nowrap', ...suppChipStyle(s.typeId) }}>
                      {s.type.toUpperCase()}
                    </span>
                  }
                  content={
                    <a href={s.stateLink ?? s.url ?? '#'} target="_blank" rel="noreferrer" style={{ color: color.linkBlue, textDecoration: 'none', fontWeight: fontWeight.normal }}>
                      {s.description || s.title}<ExternalLinkIcon />
                    </a>
                  }
                />
              ))}
            </CollapsibleSection>
          )
        })()}

        {/* More details: fields only the bill's provider publishes */}
        {bill.extras && hasPanelExtras && (
          <CollapsibleSection
            id="section-extras"
            label="More details"
            count={placeExtras(bill.extras.fields).panel.length}
            open={showExtras}
            onToggle={() => setShowExtras(v => !v)}
            hasPrev={hasBillText || hasAmendments || hasActions || hasHearings || hasDocuments}
            flashed={flashedSectionId === 'section-extras'}
          >
            <ProviderExtrasList fields={placeExtras(bill.extras.fields).panel} />
          </CollapsibleSection>
        )}
      </div>

      {/* Why values this page never set appear here: the group's other bills share them. And, for an admin,
          another bill that looks like an identical companion (#521). */}
      {(() => {
        const companions = (bill.groupBills ?? []).filter(g => g.billId !== bill.id)
        const suggestion = isAdmin ? bill.companionSuggestion ?? null : null
        if (companions.length === 0 && !suggestion) return null
        // Indented to the comments heading below them (the card's 1px border and 16px of padding), so the lines
        // and the heading start at the same x, and set closer to the comments and position boxes they describe
        // than to the bill card above: 32px above the first line, and the columns' 24px of top padding less 8px
        // below the last.
        const lineStyle = (first: boolean, last: boolean): React.CSSProperties => ({
          margin: `${first ? 32 : 4}px 0 ${last ? -8 : 0}px 17px`, fontSize: fontSize.sm, lineHeight: 1.6, color: color.textMuted,
        })
        const actionStyle = (disabled: boolean): React.CSSProperties => ({
          background: 'none', border: 'none', padding: 0, font: 'inherit', color: color.linkBlue,
          cursor: disabled ? 'not-allowed' : 'pointer', textDecoration: 'underline',
        })
        const actionsDisabled = suggestionBusy || demoLocked
        return (
          <>
            {companions.length > 0 && (
              <p data-testid="group-shares-line" style={lineStyle(true, !suggestion)}>
                {upperFirst(groupSharedThings(config?.orgNoun ?? DEFAULT_ORG_NOUN, customFieldDefs.length > 0))} are shared with{' '}
                {companions.map((g, i) => (
                  <Fragment key={g.billId}>
                    {i === 0 ? null : companions.length === 2 ? ' and ' : i === companions.length - 1 ? ', and ' : ', '}
                    <CompanionBadge billId={g.billId} billNumber={g.billNumber} groupBills={bill.groupBills} sentence={companionSentence('member', g.billNumber)} inline />
                  </Fragment>
                ))}
                .
              </p>
            )}
            {suggestion && (
              <p data-testid="companion-suggestion-line" style={lineStyle(companions.length === 0, true)}>
                Possibly the same as{' '}
                <CompanionBadge billId={suggestion.billId} billNumber={suggestion.billNumber} link={suggestion} sentence={companionSentence('suggestion', suggestion.billNumber)} inline />
                .{' '}
                <button
                  type="button"
                  disabled={actionsDisabled}
                  style={actionStyle(actionsDisabled)}
                  title={`${bill.billNumber} and ${suggestion.billNumber} have the same title, one in each chamber. Grouping them shares ${groupSharedThings(config?.orgNoun ?? DEFAULT_ORG_NOUN, customFieldDefs.length > 0, 'and', true)}.`}
                  onClick={async () => {
                    if (actionsDisabled) return
                    setSuggestionBusy(true)
                    try {
                      if (await groupByHand(bill.id, bill.billNumber, suggestion.billId, suggestion.billNumber)) await refetchBill()
                    } catch (err) {
                      // A refusal says why (two bills split apart, and how to undo the split).
                      setCopyFeedback(err instanceof ApiError && err.status === 409 ? err.message : "Couldn't group the bills. Try again.")
                      later('copyFeedback', () => setCopyFeedback(null), 6000)
                    } finally {
                      setSuggestionBusy(false)
                    }
                  }}
                >
                  Group them
                </button>
                {' · '}
                <button
                  type="button"
                  disabled={actionsDisabled}
                  style={actionStyle(actionsDisabled)}
                  title={`Don't suggest ${suggestion.billNumber} for ${bill.billNumber} again.`}
                  onClick={async () => {
                    if (actionsDisabled) return
                    setSuggestionBusy(true)
                    try {
                      await apiFetch(`/bills/${bill.id}/companion-suggestion/dismiss`, { method: 'POST', body: JSON.stringify({ withBillId: suggestion.billId }) })
                      setBill(b => (b ? { ...b, companionSuggestion: null } : b))
                      void refetchBill()
                    } catch {
                      setCopyFeedback("Couldn't dismiss the suggestion. Try again.")
                      later('copyFeedback', () => setCopyFeedback(null), 4000)
                    } finally {
                      setSuggestionBusy(false)
                    }
                  }}
                >
                  Dismiss
                </button>
              </p>
            )}
          </>
        )
      })()}

      {/* Two-column layout */}
      <div className="bill-detail-columns" style={{ display: 'flex', gap: 24, padding: '24px 0' }}>

        {/* Left column */}
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 16 }}>

          {/* Comments. With discussion off (#1172) the card stays only for its activity lines. */}
          {(discussionOn || hasActivity) && <div id="section-comments" data-tour="bill-comments bill-discussion" style={{ ...CARD, padding: 16, boxShadow: flashedSectionId === 'section-comments' ? `0 0 0 3px ${color.borderAmber}` : (CARD.boxShadow as string | undefined), transition: 'box-shadow 0.6s ease' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, marginBottom: 14 }}>
              <div style={SECTION_LABEL}>
                {!discussionOn ? 'Activity' : hasActivity ? 'Comments and activity' : 'Comments'}{shownComments.length > 0 && <span style={{ ...COUNT_BADGE, textTransform: 'none', letterSpacing: 0, marginLeft: 6 }}>{shownComments.length}</span>}
              </div>
              {discussionOn && canMuteComments && <CommentsMuteButton muted={commentsMute.muted} pending={commentsMute.pending} onToggle={commentsMute.toggle} />}
            </div>
            {threadItems(shownComments, thread).map((item, idx) => {
              if (item.kind === 'activity') {
                return (
                  <Fragment key={`activity-${item.lines[0].key}`}>
                    {idx > 0 && <ThreadRule />}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {item.lines.map(line => <ThreadLineView key={line.key} line={line} positionLabel={threadPositionLabel} renderBill={renderChangeBill} />)}
                    </div>
                  </Fragment>
                )
              }
              const { comment } = item
              return (
                <Fragment key={comment.id}>
                {idx > 0 && <ThreadRule />}
                <div id={`comment-${comment.id}`} className={`comment-row${newCommentIds.has(comment.id) ? ' comment-new' : ''}`} style={{ borderRadius: radius.md, boxShadow: flashedCommentId === comment.id || backlinkHoverId === comment.id ? `0 0 0 3px ${color.borderAmber}` : 'none', transition: 'box-shadow 0.6s ease' }}>
                  <div className="comment-header" style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                    {/* Comment header (name / title / date) — shared with the
                        @-mention email's card row via COMMENT_STYLE; keep both in sync there.
                        On a phone mobile.css gives the name and title one line and the bill badge,
                        date, and actions the next, by class name. */}
                    <span data-testid="comment-header-left" className="comment-header-left">
                    <span
                      style={{ fontSize: COMMENT_STYLE.nameSize, fontWeight: COMMENT_STYLE.nameWeight, color: COMMENT_STYLE.nameColor, position: 'relative', cursor: 'default' }}
                      onMouseEnter={() => setHoveredCommentUser(comment.id)}
                      onMouseLeave={() => setHoveredCommentUser(null)}
                    >
                      {comment.userName}
                      {comment.userTitle && (
                        <span style={{ fontSize: COMMENT_STYLE.titleSize, fontWeight: COMMENT_STYLE.titleWeight, color: COMMENT_STYLE.titleColor, marginLeft: 4 }}>{comment.userTitle}</span>
                      )}
                      {hoveredCommentUser === comment.id && (() => {
                        const commenter = usersData.find(u => u.id === comment.userId)
                        const userRoles = commenter?.roles ?? []
                        if (userRoles.length === 0) return null
                        return (
                          <div style={{
                            ...TOOLTIP_STYLE,
                            position: 'absolute',
                            left: 0,
                            top: 'calc(100% + 4px)',
                            transform: 'none',
                            padding: '6px 12px',
                          }}>
                            <div style={{ ...SECTION_LABEL, marginBottom: 4 }}>Roles</div>
                            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                              {sortRoles(userRoles).map(r => (
                                <span key={r.id} style={ROLE_CHIP}>{r.name}</span>
                              ))}
                            </div>
                          </div>
                        )
                      })()}
                    </span>
                    </span>
                    <span data-testid="comment-header-right" className="comment-header-right" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      {/* A comment posted on a companion in this bill's group: that bill's badge, in the
                          right-hand cluster just before the time so its place does not depend on the name's
                          length. One from a bill no longer in the group links by id. */}
                      {comment.billId && comment.billId !== bill.id && comment.billNumber && (
                        <CompanionBadge billId={comment.billId} billNumber={comment.billNumber} groupBills={bill.groupBills} sentence={companionSentence('comment', comment.billNumber)} />
                      )}
                      <span className="comment-header-date" title={absoluteTime(comment.createdAt)} style={{ fontSize: COMMENT_STYLE.dateSize, color: COMMENT_STYLE.dateColor, cursor: 'default' }}>{relativeTime(comment.createdAt)}</span>
                      {discussionOn && editingCommentId !== comment.id && (
                        <button
                          type="button"
                          className="comment-reply"
                          aria-label={`Reply to ${comment.userName}`}
                          // Pressing a button can clear the text selected in a comment: Reply quotes that selection.
                          onMouseDown={e => e.preventDefault()}
                          onClick={() => handleReply(comment)}
                          style={{ fontSize: fontSize.sm, color: color.textMuted, background: 'none', border: 'none', cursor: 'pointer', padding: 0 }}>
                          Reply
                        </button>
                      )}
                      {(comment.userId === user?.id || user?.role === 'admin' || user?.role === 'owner') && editingCommentId !== comment.id && (
                        <>
                          {comment.userId === user?.id && (
                            <button onClick={() => setEditingCommentId(comment.id)}
                              style={{ fontSize: fontSize.sm, color: color.textMuted, background: 'none', border: 'none', cursor: 'pointer', padding: 0 }}>
                              Edit
                            </button>
                          )}
                          <button onClick={() => handleDeleteComment(comment.id)}
                            disabled={demoLocked}
                            style={{ fontSize: fontSize.sm, color: color.textErrorRed, background: 'none', border: 'none', cursor: demoLocked ? 'not-allowed' : 'pointer', opacity: demoLocked ? 0.5 : 1, padding: 0 }}>
                            Delete
                          </button>
                        </>
                      )}
                    </span>
                  </div>
                  {editingCommentId === comment.id
                    ? (
                      <div style={{ marginBottom: 8 }}>
                        <RichTextEditor
                          initialContent={comment.content}
                          onSubmit={(html) => handleSaveEdit(comment.id, html)}
                          onCancel={() => setEditingCommentId(null)}
                          submitLabel="Save"
                          allowEmpty={(comment.attachments?.length ?? 0) > 0}
                          placeholder="Edit comment…"
                          billQuoteSource={billQuoteSource}
                          // eslint-disable-next-line jsx-a11y/no-autofocus -- pre-existing: focus follows the user's own click/Enter into edit mode, out of scope for this task's focus-management redesign
                          autoFocus
                        />
                      </div>
                    )
                    : comment.content.trim() && <div data-comment-body style={{ margin: '0 0 8px' }}><CommentContent content={comment.content} users={usersData} roles={rolesData} fontSize={COMMENT_STYLE.bodySize} knownComments={loadedComments} /></div>
                  }
                  <CommentAttachments attachments={comment.attachments} />
                  <ReplyBacklinks replies={backlinks.get(comment.id) ?? []} onHighlight={setBacklinkHoverId} onJump={(id) => navigate({ pathname: location.pathname, search: location.search, hash: `#comment-${id}` })} />
                  <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center', position: 'relative' }}>
                    {comment.reactions.map((r) => (
                      <span key={r.emoji} style={{ position: 'relative', display: 'inline-block' }}
                        onMouseEnter={(e) => {
                          if (r.reactors.length === 0) return
                          const tip = e.currentTarget.querySelector<HTMLElement>('.reaction-tip')
                          if (tip) tip.style.display = 'block'
                        }}
                        onMouseLeave={(e) => {
                          const tip = e.currentTarget.querySelector<HTMLElement>('.reaction-tip')
                          if (tip) tip.style.display = 'none'
                        }}
                      >
                        <button
                          onClick={() => handleReaction(comment.id, r.emoji)}
                          style={{
                            fontSize: fontSize.sm, padding: '2px 8px', borderRadius: radius.xl, border: '1px solid',
                            borderColor: r.userReacted ? color.accentBlueMuted : color.borderDefault,
                            background: r.userReacted ? color.bgInfo : color.white,
                            cursor: 'pointer',
                          }}
                        >
                          {r.emoji} {r.count}
                        </button>
                        <span className="reaction-tip" style={{
                          display: 'none',
                          position: 'absolute',
                          bottom: 'calc(100% + 6px)',
                          left: 0,
                          background: color.tooltipBg,
                          color: color.textOnFill,
                          fontSize: fontSize.sm,
                          borderRadius: radius.sm,
                          padding: '6px 10px',
                          whiteSpace: 'nowrap',
                          zIndex: 10,
                          pointerEvents: 'none',
                          lineHeight: 1.6,
                        }}>
                          {r.reactors.map((reactor) => (
                            <div key={reactor.name}>
                              <span style={{ fontWeight: fontWeight.semibold }}>{reactor.name}</span>
                              {reactor.title && <span style={{ color: color.borderStrong, marginLeft: 4 }}>{reactor.title}</span>}
                            </div>
                          ))}
                          <span style={{
                            position: 'absolute',
                            top: '100%',
                            left: 12,
                            width: 0, height: 0,
                            borderLeft: '5px solid transparent',
                            borderRight: '5px solid transparent',
                            borderTop: `6px solid ${color.tooltipBg}`,
                          }} />
                        </span>
                      </span>
                    ))}
                    <button
                      aria-label="Add reaction"
                      onClick={() => setOpenPickerFor(openPickerFor === comment.id ? null : comment.id)}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 1,
                        background: 'none',
                        border: `1px solid ${color.borderDefault}`,
                        borderRadius: radius.xl,
                        padding: '2px 8px',
                        cursor: 'pointer',
                        color: color.textMuted,
                        fontSize: fontSize.sm,
                      }}
                    >
                      <span className="material-symbols-outlined" style={{ fontSize: fontSize.lg }}>add_reaction</span>
                    </button>
                    {openPickerFor === comment.id && (
                      <div style={{ position: 'absolute', bottom: '100%', left: 0, zIndex: 20, marginBottom: 4 }}>
                        <ReactionPicker
                          onSelect={(emoji) => { handleReaction(comment.id, emoji); setOpenPickerFor(null) }}
                        />
                      </div>
                    )}
                  </div>
                </div>
                </Fragment>
              )
            })}
            {discussionOn && <div style={{ marginTop: 12 }}>
              {/* Key on the bill so navigating to another bill remounts a fresh,
                  empty composer. Without this, the unkeyed editor keeps the prior
                  bill's draft text across the spinner-less prefetch navigation
                  (BillDetail stays mounted and just swaps data). */}
              <RichTextEditor
                // Attachments are read when the editor is created, so the key also
                // remounts it once /config says they are on. Never on a demo, whatever /config says.
                key={`${bill.id}:${commentAttachments ? 'files' : 'text'}`}
                ref={composerRef}
                attachments={commentAttachments}
                billQuoteSource={billQuoteSource}
                onSubmit={handlePostComment}
                placeholder="Add a comment…"
                submitLabel="Post"
              />
            </div>}
          </div>}

          {/* Custom fields */}
          <CustomFieldsSection
            fields={customFieldDefs}
            billId={bill.id}
            values={bill.customFieldValues}
            isAdmin={isAdmin}
            onUpdate={(fieldId, value, setBy) => {
              setBill(prev => {
                if (!prev) return prev
                const newValues = { ...prev.customFieldValues }
                if (value === null) {
                  delete newValues[fieldId]
                } else {
                  newValues[fieldId] = { value, setBy, updatedAt: displayNowIso() }
                }
                return { ...prev, customFieldValues: newValues }
              })
            }}
          />

        </div>

        {/* Right column */}
        <div className="bill-detail-right-col" style={{ width: 272, display: 'flex', flexDirection: 'column', gap: 16, flexShrink: 0 }}>

          {/* Association position */}
          <div data-tour="bill-position bill-discussion" style={{ ...CARD, padding: 16 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <span style={SECTION_LABEL}>{orgPositionLabel(config?.orgNoun ?? DEFAULT_ORG_NOUN)}</span>
              <InfoTooltip text="Only admins can set this position." />
            </div>
            {isAdmin
              ? (
                <>
                  <CompactPositionSelect
                    billId={bill.id}
                    current={position}
                    options={config?.positionVocabulary ?? ['Support', 'Oppose', 'Amend', 'Monitor', 'No Position']}
                    size="lg"
                    onChange={(p) => {
                      setPosition(p)
                      if (p) {
                        setPositionMeta({ setByName: displayName(user!), updatedAt: displayNowIso() })
                      } else {
                        setPositionMeta(null)
                      }
                    }}
                  />
                  {positionMeta && (
                    <div title={absoluteTime(positionMeta.updatedAt)} style={{ ...CHROME_TEXT, marginTop: 6, cursor: 'default' }}>
                      Set by {positionMeta.setByName} · {relativeTime(positionMeta.updatedAt)}
                    </div>
                  )}
                </>
              )
              : position
                ? (
                  <div>
                    <PositionBadge position={position} />
                    {positionMeta && (
                      <div title={absoluteTime(positionMeta.updatedAt)} style={{ ...CHROME_TEXT, marginTop: 4, cursor: 'default' }}>
                        Set by {positionMeta.setByName} · {relativeTime(positionMeta.updatedAt)}
                      </div>
                    )}
                  </div>
                )
                : <span style={{ fontSize: fontSize.sm, color: color.textMuted }}>No position set</span>
            }
          </div>

          {discussionOn && <div data-tour="bill-discussion">
            <SentimentBars voteCounts={voteCounts} memberVotes={bill.memberVotes} isAdmin={isAdmin} myVote={myVote} onVote={user?.canVote === true ? handleVote : undefined} canVote={user?.canVote} />
          </div>}

          <div id="section-note" data-tour="bill-discussion" style={{ borderRadius: radius.lg, boxShadow: flashedSectionId === 'section-note' ? `0 0 0 3px ${color.borderAmber}` : 'none', transition: 'box-shadow 0.6s ease' }}>
            <PersonalNote key={bill.id} billId={bill.id} initialContent={bill.myNote} notes={bill.myNotes} />
          </div>
        </div>
      </div>

      {/* Footer */}
      <div style={{ padding: '12px 0', borderTop: `1px solid ${color.borderDefault}` }}>
        <Link to={sessionStorage.getItem('lastBillsUrl') ?? '/bills'} style={{ fontSize: fontSize.sm, color: color.linkBlue, textDecoration: 'none' }}>← Back to bills</Link>
      </div>

      {groupWithOpen && (
        <GroupWithDialog
          billId={bill.id}
          billNumber={bill.billNumber}
          groupBillIds={(bill.groupBills ?? []).map(b => b.billId).concat(bill.id)}
          shares={groupSharedThings(config?.orgNoun ?? DEFAULT_ORG_NOUN, customFieldDefs.length > 0, 'and', true)}
          onClose={() => setGroupWithOpen(false)}
          onGrouped={() => { setGroupWithOpen(false); void refetchBill() }}
        />
      )}

      {copyFeedback && (
        <div style={{
          position: 'fixed', bottom: 24, left: '50%', transform: 'translateX(-50%)',
          zIndex: 300,
          background: color.textSlate,
          color: color.textOnFill,
          padding: '10px 20px',
          borderRadius: radius.md,
          fontSize: fontSize.sm,
          boxShadow: shadow.md,
          pointerEvents: 'none',
        }}>
          {copyFeedback}
        </div>
      )}
      </div>
  )
}
