import { Fragment, useId, useState } from 'react'
import { TabularRow, badgeColumnWidth } from './TabularRow'
import { HoverTooltip } from './HoverTooltip'
import { companionSentence } from './CompanionBadge'
import { useMultiState } from '../context/ConfigContext'
import { CHROME_TEXT, SR_ONLY } from '../lib/textStyles'
import { CompanionBadge } from './CompanionBadge'
import type { BillTagged, GroupAction, GroupActionSource, GroupBillLink } from '../../../shared/companionGroups'
import { ExternalLinkIcon } from './ExternalLinkIcon'
import { PartyBadge } from './PartyBadge'
import { color, radius, fontSize, fontWeight } from '../styles/tokens'
import { httpUrl } from '../../../shared/httpUrl'
import { groupVotes, type VoteTone } from '../lib/voteWords'
import { isBillDetailStale, stripDatePrefix, syntheticLatestAction } from '../lib/staleBillDetail'

interface HistoryEntry {
  date: string
  action: string
  chamber?: string
  importance?: number
  /** A recording of the meeting, when the bill's provider publishes one (DC's Council does). */
  videoUrl?: string
}

interface VoteEntry {
  date: string
  chamber: string | null
  desc: string
  yea: number
  nay: number
  nv: number
  absent: number
  passed: number
  /** Each legislator's vote on this roll call, where central has them (any provider). */
  legislatorVotes?: { name: string; vote: string; url?: string | null; party?: string | null }[]
}

/**
 * The Actions panel on a companion group's page: every bill's actions as the
 * detail response lists them (newest first, the page's bill first on a shared
 * date), and each bill's stored last action. Left out for a bill in no group.
 */
export interface GroupActions {
  pageBillId: string
  actions: GroupAction[]
  sources: GroupActionSource[]
  /** The companions' roll calls, each tagged with its bill (#1157). The page's own are the panel's `votes`. */
  votes?: BillTagged<VoteEntry>[]
}

/**
 * The rows a grouped Actions panel shows for each bill's stored last action that its
 * stored actions lag (a summary-level bill): one row per such bill, dated and worded
 * as that bill's last action. Shared by the panel and the section's count.
 */
export function groupSyntheticRows(group: GroupActions): { billId: string; billNumber: string; date: string; action: string; stale: boolean }[] {
  return group.sources.flatMap(s => {
    const theirs = group.actions.filter(a => a.billId === s.billId).map(a => ({ date: a.date ?? '', action: a.action }))
    const synthetic = syntheticLatestAction(theirs, s.lastAction, s.lastActionDate)
    // A bill with no stored actions still shows its last action; the notice is for one whose actions lag it.
    return synthetic ? [{ billId: s.billId, billNumber: s.billNumber, ...synthetic, stale: isBillDetailStale(theirs, s.lastAction, s.lastActionDate) }] : []
  })
}

/** How many rows a grouped panel renders, before the page's roll calls. */
export const groupActionRowCount = (group: GroupActions) => group.actions.length + groupSyntheticRows(group).length

interface LegislativeHistoryProps {
  entries: HistoryEntry[]
  votes: VoteEntry[]
  lastAction: string | null
  lastActionDate: string | null
}

type TimelineItem =
  | { kind: 'action'; date: string; chamber?: string; action: string; importance?: number; videoUrl?: string; billId?: string; billNumber?: string; staleNotice?: string }
  | { kind: 'vote'; billId?: string; billNumber?: string; date: string; chamber: string | null; desc: string; yea: number; nay: number; nv: number; absent: number; passed: number; legislatorVotes?: { name: string; vote: string; url?: string | null; party?: string | null }[] }

const TONE_COLOR: Record<VoteTone, string> = {
  yea: color.textSuccessDark,
  nay: color.textDanger,
  neutral: color.textSecondary,
}

/** A voter's name: a link to the legislator's profile when central sent an http(s) one, else plain text. */
function VoterName({ name, url }: { name: string; url?: string | null }) {
  const href = httpUrl(url)
  return (
    <span data-testid="voter-name">
      {href ? <a href={href} target="_blank" rel="noopener noreferrer" className="blue-link">{name}<ExternalLinkIcon /></a> : name}
    </span>
  )
}

function VoterNames({ voters }: { voters: { name: string; url?: string | null; party?: string | null }[] }) {
  return <>{voters.map((v, i) => <span key={i}>{i > 0 && ', '}<VoterName name={v.name} url={v.url} />{v.party?.trim() && <PartyBadge party={v.party.trim()} size="mini" />}</span>)}</>
}

/**
 * A roll call's tally: "Yea 11 · Nay 2", plus Not voting and Absent when nonzero.
 * With each legislator's vote it is the toggle for the list (a button with the same
 * ▶ as the Subjects control); without them it is plain text, since nothing would open.
 */
function RollCallTally({ vote }: { vote: Pick<VoteEntry, 'yea' | 'nay' | 'nv' | 'absent' | 'legislatorVotes'> }) {
  const [open, setOpen] = useState(false)
  const panelId = useId()
  const counts: { word: string; n: number; tone: VoteTone }[] = [
    { word: 'Yea', n: vote.yea, tone: 'yea' },
    { word: 'Nay', n: vote.nay, tone: 'nay' },
    ...(vote.nv > 0 ? [{ word: 'Not voting', n: vote.nv, tone: 'neutral' as const }] : []),
    ...(vote.absent > 0 ? [{ word: 'Absent', n: vote.absent, tone: 'neutral' as const }] : []),
  ]
  const items = counts.map((c, i) => (
    <span key={c.word} style={{ display: 'inline-block' }}>
      {i > 0 && <>{' '}<span aria-hidden="true" style={{ color: color.textMuted, margin: '0 3px' }}>·</span>{' '}</>}
      <span style={{ color: TONE_COLOR[c.tone], fontWeight: fontWeight.medium, fontVariantNumeric: 'tabular-nums' }}>{`${c.word} ${c.n}`}</span>
    </span>
  ))
  const groups = vote.legislatorVotes && vote.legislatorVotes.length > 0 ? groupVotes(vote.legislatorVotes) : []
  if (groups.length === 0) return <div style={{ color: color.textSecondary }}>{items}</div>
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen(o => !o)}
        style={{
          font: 'inherit', background: 'none', border: 'none', padding: 0, cursor: 'pointer',
          borderRadius: radius.xs, color: color.textSecondary,
          display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap',
        }}
      >
        <span aria-hidden="true" style={{
          fontSize: fontSize.xs, color: color.textMuted, display: 'inline-block',
          transform: open ? 'rotate(90deg)' : 'none', transition: 'transform 0.12s ease',
        }}>▶</span>
        <span>{items}</span>
      </button>
      {open && (
        <dl id={panelId} style={{
          margin: '6px 0 0', display: 'grid', gridTemplateColumns: 'fit-content(40%) 1fr',
          columnGap: 12, rowGap: 4, fontSize: fontSize.xs, color: color.textSecondary,
        }}>
          {groups.map(({ group, voters }) => (
            <Fragment key={group.key}>
              <dt style={{ color: TONE_COLOR[group.tone], fontWeight: fontWeight.medium, minWidth: 0, overflowWrap: 'anywhere' }}>{group.label}</dt>
              <dd style={{ margin: 0, minWidth: 0, overflowWrap: 'anywhere' }}><VoterNames voters={voters} /></dd>
            </Fragment>
          ))}
        </dl>
      )}
    </>
  )
}

/** A link to the recording of the meeting an action happened at. Only an http(s) URL becomes a link. */
function MeetingVideo({ url, action }: { url?: string; action: string }) {
  const href = httpUrl(url)
  if (!href) return null
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`Video: ${action} (opens in a new tab)`}
      style={{ marginLeft: 8, color: color.linkBlue, fontSize: fontSize.xs, textDecoration: 'none', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 2, verticalAlign: 'middle' }}
    >
      <span className="material-symbols-outlined" aria-hidden="true" style={{ fontSize: fontSize.base, lineHeight: 1 }}>play_circle</span>
      Video
    </a>
  )
}

export { syntheticLatestAction }

const isUpper = (c?: string) => c === 'S' || c === 'upper'

export const chamberLabel = (c?: string) =>
  isUpper(c) ? 'Senate'
  : c === 'H' || c === 'lower' ? 'House'
  : c === 'A' ? 'Assembly'
  : c === 'C' ? 'Council'
  : c === 'J' ? 'Joint'
  : c ?? ''

const isCouncil = (c?: string) => c === 'C'

export const chamberStyle = (c?: string): React.CSSProperties => ({
  fontSize: fontSize.xs,
  fontWeight: fontWeight.bold,
  color: isUpper(c) ? color.textTealSenate : isCouncil(c) ? color.textVioletChip : color.textAmberDark,
  background: isUpper(c) ? color.bgTeal : isCouncil(c) ? color.bgVioletChip : color.bgAmberPriority,
  padding: '1px 5px',
  borderRadius: radius.sm,
  alignSelf: 'flex-start',
  whiteSpace: 'nowrap',
  flexShrink: 0,
})

export function LegislativeHistory({ entries, votes, lastAction, lastActionDate, defaultOpen, hideHeader, group, badgeWidth, groupBills }: LegislativeHistoryProps & { defaultOpen?: boolean; hideHeader?: boolean; group?: GroupActions; badgeWidth?: string; groupBills?: GroupBillLink[] }) {
  const [open, setOpen] = useState(defaultOpen ?? false)
  const multiState = useMultiState()

  // A source's last action shows only with its date (syntheticLatestAction), so a stored last action alone doesn't open the panel.
  if (!lastAction && !(group && (group.actions.length > 0 || (group.votes?.length ?? 0) > 0 || group.sources.some(s => s.lastAction && s.lastActionDate)))) return null

  const pageBillNumber = group?.sources.find(s => s.billId === group.pageBillId)?.billNumber
  const voteItems = votes.map((v): TimelineItem => ({ kind: 'vote', billId: group?.pageBillId, billNumber: pageBillNumber, date: v.date, chamber: v.chamber, desc: v.desc, yea: v.yea, nay: v.nay, nv: v.nv, absent: v.absent, passed: v.passed, legislatorVotes: v.legislatorVotes }))

  let timeline: TimelineItem[]
  let showGapNotice = false
  if (group) {
    // A group's actions come tagged, in the order the page shows them (own bill first on a shared date).
    // A bill monitored at summary level lags its last action, so its stored last action is added as a
    // row of its own, followed by a notice naming the bill. Array.sort is stable, so ties keep that order.
    // Each bill's rows are its stored actions, then its synthetic row, so on a shared date the page's own bill
    // (first in `sources`) comes first and a synthetic row ranks after its bill's real ones.
    const synthetic = groupSyntheticRows(group)
    const items: TimelineItem[] = group.sources.flatMap((s): TimelineItem[] => [
      ...group.actions.filter(a => a.billId === s.billId).map((a): TimelineItem => ({ kind: 'action', date: a.date ?? '', chamber: a.chamber, action: a.action, importance: a.importance, videoUrl: a.videoUrl, billId: a.billId, billNumber: a.billNumber })),
      ...synthetic.filter(r => r.billId === s.billId).map((r): TimelineItem => ({ kind: 'action', date: r.date, action: r.action, billId: r.billId, billNumber: r.billNumber, ...(r.stale ? { staleNotice: r.billNumber } : {}) })),
    ])
    // The page's own votes go after its actions on a date, as on an ungrouped page.
    // A companion's roll calls follow, each under its own bill's badge.
    items.push(...voteItems)
    items.push(...(group.votes ?? []).map((v): TimelineItem => ({ kind: 'vote', billId: v.billId, billNumber: v.billNumber, date: v.date, chamber: v.chamber, desc: v.desc, yea: v.yea, nay: v.nay, nv: v.nv, absent: v.absent, passed: v.passed, legislatorVotes: v.legislatorVotes })))
    timeline = items.sort((a, b) => b.date.localeCompare(a.date))
  } else {
    // Merge history actions and votes into one sorted timeline
    timeline = [
      ...entries.map((e): TimelineItem => ({ kind: 'action', date: e.date, chamber: e.chamber, action: e.action, importance: e.importance, videoUrl: e.videoUrl })),
      ...voteItems,
    ].sort((a, b) => b.date.localeCompare(a.date))

    const synthetic = syntheticLatestAction(entries, lastAction, lastActionDate)
    if (synthetic) timeline.unshift({ kind: 'action', date: synthetic.date, action: synthetic.action })
    showGapNotice = isBillDetailStale(entries, lastAction, lastActionDate)
  }

  const hasTimeline = timeline.length > 1

  return (
    <span>
      {!hideHeader && (
        <button
          type="button"
          aria-expanded={hasTimeline ? open : undefined}
          onClick={() => hasTimeline ? setOpen(s => !s) : undefined}
          onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false) }}
          style={{
            fontSize: fontSize.sm,
            color: color.textSlate,
            background: 'none',
            border: 'none',
            borderBottom: 'none',
            cursor: hasTimeline ? 'pointer' : 'default',
            padding: 0,
          }}
        >
          {stripDatePrefix(lastAction ?? '')}
          {lastActionDate && <span style={{ color: color.textMuted, marginLeft: 4 }}>{lastActionDate}</span>}
          {hasTimeline && <span style={{ ...CHROME_TEXT, marginLeft: 4 }}>{open ? '▲' : `▼ ${timeline.length} event${timeline.length === 1 ? '' : 's'}`}</span>}
        </button>
      )}
      {(open || hideHeader) && (
        <div style={{ marginTop: 8 }}>
          {timeline.map((item, i) => (<span key={i}>
            {showGapNotice && i === 1 && (
              <div
                title="This bill is monitored at a summary level — the latest action is current, but intermediate steps are fetched only for tracked bills."
                style={{
                  textAlign: 'center',
                  color: color.textMuted,
                  fontSize: fontSize.xs,
                  fontStyle: 'italic',
                  padding: '5px 0',
                  borderTop: `1px dotted ${color.borderStrong}`,
                }}
              >
                some actions between these dates may not be shown
              </div>
            )}
            <TabularRow
              badgeWidth={group ? badgeWidth ?? badgeColumnWidth(group.sources.map(s => s.billNumber), multiState) : undefined}
              // Only a companion's rows carry a badge; the page's own bill's keep an empty cell so the columns line up.
              badge={group ? (item.billId && item.billNumber && item.billId !== group.pageBillId
                ? <CompanionBadge billId={item.billId} billNumber={item.billNumber} groupBills={groupBills} sentence={companionSentence(item.kind === 'vote' ? 'roll call' : 'action', item.billNumber)} />
                : null) : undefined}
              showTopBorder={i > 0 && !(showGapNotice && i === 1) && !(timeline[i - 1].kind === 'action' && (timeline[i - 1] as { staleNotice?: string }).staleNotice)}
              borderLeftColor={item.kind === 'vote' ? (item.passed ? color.textSuccess : color.textDanger) : undefined}
              opacity={item.kind === 'action' && item.importance === 0 ? 0.65 : 1}
              date={
                <>
                  <span style={{ whiteSpace: 'nowrap' }}>{item.date}</span>
                  {item.kind === 'vote' && (
                    <span style={{
                      fontSize: fontSize.xs, fontWeight: fontWeight.bold,
                      color: item.passed ? color.textSuccessDark : color.textDanger,
                      background: item.passed ? color.bgSuccessChip : color.bgRedPriority,
                      padding: '1px 5px', borderRadius: radius.sm, whiteSpace: 'nowrap',
                      alignSelf: 'flex-start',
                    }}>
                      {item.passed ? 'Passed' : 'Failed'}
                    </span>
                  )}
                </>
              }
              chip={item.chamber ? (item.kind === 'action'
                // Not a `title`: the label opens at once on hover. The chip is not a tab stop (a long list would
                // gain one per row for text already on screen), so a screen reader gets the same words from a hidden suffix.
                ? <HoverTooltip text={`${chamberLabel(item.chamber)} action`}><span style={chamberStyle(item.chamber)}>{chamberLabel(item.chamber)}<span style={SR_ONLY}> action</span></span></HoverTooltip>
                : <span style={chamberStyle(item.chamber)}>{chamberLabel(item.chamber)}</span>) : null}
              content={item.kind === 'action' ? (
                <>
                  <span style={{ color: color.textSlate, fontWeight: item.importance === 1 ? fontWeight.semibold : fontWeight.normal }}>
                    {stripDatePrefix(item.action)}
                  </span>
                  <MeetingVideo url={item.videoUrl} action={stripDatePrefix(item.action)} />
                </>
              ) : (
                <div>
                  <div style={{ color: color.textSlate, fontWeight: fontWeight.medium, marginBottom: 3 }}>{item.desc}</div>
                  <RollCallTally vote={item} />
                </div>
              )}
            />
            {item.kind === 'action' && item.staleNotice && i < timeline.length - 1 && (
              <div
                title="This bill is monitored at a summary level — the latest action is current, but intermediate steps are fetched only for tracked bills."
                style={{
                  textAlign: 'center',
                  color: color.textMuted,
                  fontSize: fontSize.xs,
                  fontStyle: 'italic',
                  padding: '5px 0',
                  borderTop: `1px dotted ${color.borderStrong}`,
                }}
              >
                some {item.staleNotice} actions between these dates may not be shown
              </div>
            )}
          </span>))}
        </div>
      )}
    </span>
  )
}
