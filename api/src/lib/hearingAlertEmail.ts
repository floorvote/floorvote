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
const kindWord = (h: AlertHearing) => (h.kind === 'markup' ? 'markup' : h.kind === 'meeting' ? 'meeting' : 'hearing')

/** "Cancelled: SB 12 hearing, Wednesday 9 a.m." */
export function cancelledLine(h: AlertHearing): string {
  return `Cancelled: ${billNumbers(h)} ${kindWord(h)}, ${weekdayOf(h.date)}${h.time ? ` ${formatAlertTime(h.time)}` : ''}`
}

/**
 * "Hearing tomorrow: SB 12" for one hearing, "Hearing cancelled: SB 12" for one cancelled, "3 hearings soon on your
 * priority bills" for several, and "3 hearing updates on your priority bills" for several with a cancellation among them.
 */
export function hearingAlertSubject(hearings: AlertHearing[], now: Date): string {
  if (hearings.length === 1) {
    const h = hearings[0]
    return h.cancelled ? `Hearing cancelled: ${billNumbers(h)}` : `Hearing ${dayWord(h, now)}: ${billNumbers(h)}`
  }
  if (hearings.some(h => h.cancelled)) return `${hearings.length} hearing updates on your priority bills`
  return `${hearings.length} hearings soon on your priority bills`
}

function renderHearingCard(h: AlertHearing, appUrl: string): string {
  const when = h.time ? `${formatAlertDate(h.date)}, ${formatAlertTime(h.time)}` : formatAlertDate(h.date)
  const name = h.description?.trim() || (h.kind === 'markup' ? 'Markup' : h.kind === 'meeting' ? 'Meeting' : 'Hearing')
  const title = h.cancelled ? cancelledLine(h) : name
  const place = h.location?.trim()
  const chips = h.bills.map(b =>
    `<a href="${escHtml(b.href)}" style="text-decoration:none;">${renderBillChip({ id: b.id, billNumber: b.billNumber, state: b.state })}</a>`).join('')
  return `<div style="background:${color.white};border:1px solid ${color.borderDefault};border-radius:${radius.lg}px;box-shadow:0 1px 3px rgba(0,0,0,0.04);margin-bottom:8px;padding:10px 12px;">
  <div style="font-size:${fontSize.sm}px;font-weight:${fontWeight.semibold};color:${color.textPrimary};">${escHtml(title)}</div>
${h.cancelled ? `  <div style="font-size:${fontSize.xs}px;color:${color.textMuted};margin-top:2px;">${escHtml(name)}</div>\n` : ''}  <div style="font-size:${fontSize.xs}px;color:${color.textMuted};margin-top:2px;${h.cancelled ? 'text-decoration:line-through;' : ''}">${metaIcon('schedule', appUrl)}${escHtml(when)}</div>
  ${place ? `<div style="font-size:${fontSize.xs}px;color:${color.textMuted};margin-top:2px;">${metaIcon('location_on', appUrl)}${escHtml(place)}</div>` : ''}
  <div style="display:flex;flex-wrap:wrap;margin-top:3px;">${chips}</div>
</div>`
}

/** The short-notice hearing alert, in the shared email shell, styled like the week ahead email's cards. */
export function renderHearingAlertEmail({ hearings, assocName, appUrl }: { hearings: AlertHearing[]; assocName: string; appUrl: string }): string {
  const n = hearings.length
  const cancelled = hearings.filter(h => h.cancelled).length
  const signalHtml = cancelled === 0
    ? (n === 1 ? 'A hearing on a priority bill was just scheduled' : `${n} hearings on priority bills were just scheduled`)
    : cancelled === n
      ? (n === 1 ? 'A hearing on a priority bill was just cancelled' : `${n} hearings on priority bills were just cancelled`)
      : `${n} updates on hearings of priority bills`
  return renderEmailShell({
    instanceName: assocName,
    appUrl,
    signalHtml,
    bodyHtml: hearings.map(h => renderHearingCard(h, appUrl)).join(''),
    ctaHtml: emailButton(`${escHtml(appUrl)}/calendar`, 'View calendar'),
    footerHtml: emailFooterLink(`${escHtml(appUrl)}/notifications#setting-week-ahead`, 'Manage email settings'),
  })
}
