import { color, fontSize, fontWeight, radius } from '../../../shared/tokens'
import { renderEmailShell, emailButton, emailFooterLink } from './emailShell'
import { renderBillChip, metaIcon } from './weekAheadEmail'
import { escHtml } from './escHtml'
import { localParts, addDays } from './hearingAlertWindow'

/** One hearing a short-notice alert lists: a real meeting, with every prioritized bill it hears. */
export interface AlertHearing {
  date: string
  /** 'HH:MM:SS' in the state's time, or null for a hearing with a date and no time. */
  time: string | null
  location: string | null
  description: string | null
  /** The calendar row's kind ('hearing', 'markup', 'meeting'), which names an entry with no description. */
  kind?: string | null
  /** The state's capitol zone, which the date and time are in. */
  zone: string
  /** The hearing was cancelled: the entry reads "Cancelled: SB 12 hearing, Wednesday 9 a.m." and date and time are its old ones. */
  cancelled?: boolean
  /** The hearing moved: date and time are its new ones, and the entry reads "Moved: SB 12 hearing, now Wednesday 2 p.m." with these struck through. */
  movedFrom?: { date: string; time: string | null }
  bills: { id: string; billNumber: string; state: string | null; href: string }[]
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

const weekdayOf = (date: string) => WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()]

/** "Wednesday, December 2" */
export function formatAlertDate(date: string): string {
  const [, m, d] = date.split('-').map(Number)
  return `${weekdayOf(date)}, ${MONTHS[m - 1]} ${d}`
}

/** AP style: "9 a.m.", "1:30 p.m.", "noon". */
export function formatAlertTime(time: string): string {
  const [h, m] = time.split(':').map(Number)
  if (h === 12 && m === 0) return 'noon'
  const suffix = h >= 12 ? 'p.m.' : 'a.m.'
  const h12 = h % 12 === 0 ? 12 : h % 12
  return m === 0 ? `${h12} ${suffix}` : `${h12}:${String(m).padStart(2, '0')} ${suffix}`
}

/** "today", "tomorrow", or the weekday, as seen from `now` in the hearing's zone. */
export function dayWord(h: Pick<AlertHearing, 'date' | 'zone'>, now: Date): string {
  const today = localParts(now, h.zone).date
  if (h.date === today) return 'today'
  if (h.date === addDays(today, 1)) return 'tomorrow'
  return weekdayOf(h.date)
}

const billNumbers = (h: AlertHearing) => h.bills.map(b => b.billNumber).join(', ')
/** What an entry is called by its kind, lowercase for a sentence: "hearing", "markup", or "meeting". */
const kindWord = (h: Pick<AlertHearing, 'kind'>) => (h.kind === 'markup' ? 'markup' : h.kind === 'meeting' ? 'meeting' : 'hearing')
const weekdayAndTime = (h: Pick<AlertHearing, 'date' | 'time'>) => `${weekdayOf(h.date)}${h.time ? ` ${formatAlertTime(h.time)}` : ''}`

/** "Cancelled: SB 12 hearing, Wednesday 9 a.m." */
export function cancelledLine(h: AlertHearing): string {
  return `Cancelled: ${billNumbers(h)} ${kindWord(h)}, ${weekdayAndTime(h)}`
}

/** "Moved: SB 12 hearing, now Wednesday 2 p.m." */
export function movedLine(h: AlertHearing): string {
  return `Moved: ${billNumbers(h)} ${kindWord(h)}, now ${weekdayAndTime(h)}`
}

const whenOf = (h: Pick<AlertHearing, 'date' | 'time'>) => (h.time ? `${formatAlertDate(h.date)}, ${formatAlertTime(h.time)}` : formatAlertDate(h.date))

/**
 * "Hearing tomorrow: SB 12" for one hearing, "Hearing moved: SB 12" or "Hearing cancelled: SB 12" for one of those,
 * "3 hearings soon on your prioritized bills" for several, and "3 hearing updates on your prioritized bills" for several
 * with a move or a cancellation among them.
 */
export function hearingAlertSubject(hearings: AlertHearing[], now: Date): string {
  if (hearings.length === 1) {
    const h = hearings[0]
    if (h.cancelled) return `Hearing cancelled: ${billNumbers(h)}`
    if (h.movedFrom) return `Hearing moved: ${billNumbers(h)}`
    return `Hearing ${dayWord(h, now)}: ${billNumbers(h)}`
  }
  if (hearings.some(h => h.cancelled || h.movedFrom)) return `${hearings.length} hearing updates on your prioritized bills`
  return `${hearings.length} hearings soon on your prioritized bills`
}

function renderHearingCard(h: AlertHearing, appUrl: string): string {
  const description = h.description?.trim()
  const kind = kindWord(h)
  const name = description || `${kind[0].toUpperCase()}${kind.slice(1)}`
  const title = h.cancelled ? cancelledLine(h) : h.movedFrom ? movedLine(h) : name
  const place = h.location?.trim()
  const muted = `font-size:${fontSize.xs}px;color:${color.textMuted};margin-top:2px;`
  const struck = 'text-decoration:line-through;'
  const chips = h.bills.map(b =>
    `<a href="${escHtml(b.href)}" style="text-decoration:none;">${renderBillChip({ id: b.id, billNumber: b.billNumber, state: b.state })}</a>`).join('')
  const lines = [
    // A cancelled or moved entry's title already names the kind, so its description follows only when it has one.
    ...((h.cancelled || h.movedFrom) && description ? [`<div style="${muted}">${escHtml(description)}</div>`] : []),
    ...(h.movedFrom ? [`<div style="${muted}${struck}">${metaIcon('schedule', appUrl)}${escHtml(whenOf(h.movedFrom))}</div>`] : []),
    `<div style="${muted}${h.cancelled ? struck : ''}">${metaIcon('schedule', appUrl)}${escHtml(whenOf(h))}</div>`,
    ...(place ? [`<div style="${muted}">${metaIcon('location_on', appUrl)}${escHtml(place)}</div>`] : []),
  ]
  return `<div style="background:${color.white};border:1px solid ${color.borderDefault};border-radius:${radius.lg}px;box-shadow:0 1px 3px rgba(0,0,0,0.04);margin-bottom:8px;padding:10px 12px;">
  <div style="font-size:${fontSize.sm}px;font-weight:${fontWeight.semibold};color:${color.textPrimary};">${escHtml(title)}</div>
  ${lines.join('\n  ')}
  <div style="display:flex;flex-wrap:wrap;margin-top:3px;">${chips}</div>
</div>`
}

/** The short-notice hearing alert, in the shared email shell, styled like the week ahead email's cards. */
export function renderHearingAlertEmail({ hearings, assocName, appUrl }: { hearings: AlertHearing[]; assocName: string; appUrl: string }): string {
  const n = hearings.length
  const cancelled = hearings.filter(h => h.cancelled).length
  const moved = hearings.filter(h => h.movedFrom).length
  const added = n - cancelled - moved
  const signalHtml = cancelled === 0 && moved === 0
    ? (n === 1 ? 'A hearing on a prioritized bill was just scheduled' : `${n} hearings on prioritized bills were just scheduled`)
    : added === 0 && moved === 0
      ? (n === 1 ? 'A hearing on a prioritized bill was just cancelled' : `${n} hearings on prioritized bills were just cancelled`)
      : added === 0 && cancelled === 0
        ? (n === 1 ? 'A hearing on a prioritized bill was just moved' : `${n} hearings on prioritized bills were just moved`)
        : `${n} updates on hearings of prioritized bills`
  return renderEmailShell({
    instanceName: assocName,
    appUrl,
    signalHtml,
    bodyHtml: hearings.map(h => renderHearingCard(h, appUrl)).join(''),
    ctaHtml: emailButton(`${escHtml(appUrl)}/calendar`, 'View calendar'),
    footerHtml: emailFooterLink(`${escHtml(appUrl)}/notifications#setting-week-ahead`, 'Manage email settings'),
  })
}
