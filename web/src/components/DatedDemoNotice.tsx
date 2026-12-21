import { useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { color, fontSize, fontWeight, radius, BRAND_FONT } from '../styles/tokens'
import { PRODUCT_NAME, PRODUCT_SITE_NAME, PRODUCT_SITE_URL } from '../../../shared/brand'
import { useAuth } from '../hooks/useAuth'
import { useConfig } from '../context/ConfigContext'
import { useIsBreakpoint } from '../hooks/use-is-breakpoint'
import { formatLongDate, formatShortDate } from '../lib/calendarDate'
import { demoOrgName } from '../lib/demoDate'
import { demoBootstrap } from '../lib/demoBootstrap'
import { demoGuideNow } from '../lib/demoGuide'
import { demoSnapshotKey, rememberWelcomeClosed, welcomeSeenRecently } from '../lib/demoWelcomeSeen'
import { Dialog } from './ui/Dialog'
import { Wordmark } from './Wordmark'
import { DemoTour } from './DemoTour'
import { DemoTourClosing } from './DemoTourClosing'

// What a dated demo (#1132) shows in place of the dismissible banner: a welcome
// screen and a marker that stays. The welcome opens on a first visit, again 7
// days after the visitor last closed it, again for a new snapshot
// (lib/demoWelcomeSeen.ts), and whenever the visitor presses the marker.
// App.tsx renders this only when the instance is a demo and config carries a
// demo date.

// The organization's name: config's once it has answered, else the page's own (lib/demoBootstrap.ts).
function associationNameNow(config: ReturnType<typeof useConfig>['config']): string | undefined {
  return config ? config.associationName : demoBootstrap()?.associationName
}

export function DatedDemoNotice({ demoDate }: { demoDate: string }) {
  const { user } = useAuth()
  const { config } = useConfig()
  const snapshot = demoSnapshotKey(demoDate, { associationName: associationNameNow(config) })
  // Read once, when the page loads. Date.now(), not the display clock: see lib/demoWelcomeSeen.ts.
  const [open, setOpen] = useState(() => !welcomeSeenRecently(snapshot, Date.now()))
  const [touring, setTouring] = useState(false)
  // The card after the tour's last stop (the seed's `tourClosing`).
  const [closingOpen, setClosingOpen] = useState(false)
  const date = formatLongDate(demoDate)
  const guide = demoGuideNow(config)

  function closeWelcome() {
    rememberWelcomeClosed(snapshot, Date.now())
    setOpen(false)
  }

  // Finishing, skipping, Escape, and leaving by hand all end the tour, and any of them counts as closing the welcome.
  function endTour() {
    closeWelcome()
    setTouring(false)
  }

  // Done on the last stop ends the tour as finished, and the closing card (when the seed has one) takes the visitor to the Feed.
  function finishTour() {
    endTour()
    setClosingOpen(true)
  }

  // "Show me around" closes the welcome without recording it: the tour's end does that.
  function startTour() {
    setOpen(false)
    setTouring(true)
  }

  return (
    <>
      <DemoMarker demoDate={demoDate} onOpenWelcome={() => setOpen(true)} />
      {/* Waits for the signed-in member, so the welcome never opens without a name. */}
      {open && user && <DemoWelcome name={user.name} title={user.title} date={date} orgDescription={guide.welcome.orgDescription} stopCount={guide.tour.length} onClose={closeWelcome} onTour={startTour} />}
      {touring && guide.tour.length > 0 && <DemoTour stops={guide.tour} onEnd={endTour} onDone={guide.closing ? finishTour : undefined} />}
      {closingOpen && guide.closing && <DemoTourClosing closing={guide.closing} onClose={() => setClosingOpen(false)} />}
    </>
  )
}

/**
 * The permanent one-line marker. It sits in the column flow above the page, as
 * the banner does, so it is in view on every page without covering a control,
 * and the scroll containers below it keep their own sticky headers. A pale
 * honey strip with a Honey rule under it. A link cannot live
 * inside a button, so the strip is a plain container: "Demo." and the record
 * sentence are one button that reopens the welcome, and FloorVote.org is a
 * link beside it. Nothing dismisses it, and it is no live region: it is read once, in place.
 */
function DemoMarker({ demoDate, onOpenWelcome }: { demoDate: string; onOpenWelcome: () => void }) {
  const narrow = useIsBreakpoint('max', 768)
  // A phone's one line has room for the short form only.
  const record = narrow ? `Record as of ${formatShortDate(demoDate)}.` : `Legislative record as of ${formatLongDate(demoDate)}.`
  const siteName = narrow ? PRODUCT_SITE_NAME : `Learn more at ${PRODUCT_SITE_NAME}.`
  return (
    <div
      className="demo-marker"
      data-testid="demo-marker"
      style={{
        background: color.bgWarnSoft,
        color: color.textPrimary,
        borderBottom: `1px solid ${color.accentAmber}`,
        padding: narrow ? '5px 8px' : '6px 16px',
        textAlign: 'center',
        fontSize: fontSize.base,
        fontWeight: fontWeight.normal,
        lineHeight: 1.4,
        flexShrink: 0,
      }}
    >
      <button
        type="button"
        className="demo-marker-about"
        data-testid="demo-marker-about"
        onClick={onOpenWelcome}
        // The visible sentence, then what pressing it does.
        aria-label={`Demo. ${record} About this demo`}
        title="About this demo"
      >
        <span style={{ fontWeight: fontWeight.semibold }}>Demo.</span> {record}
      </button>{' '}
      <a href={PRODUCT_SITE_URL} target="_blank" rel="noopener noreferrer" style={{ color: color.linkBlue }}>{siteName}</a>
    </div>
  )
}

/**
 * The welcome screen. The navy brand strip of the sidebar and phone bar opens
 * it, with the wordmark, a Demo tag, and a Honey rule; then a heading and three
 * lines, each marked by an icon. On a desktop it is a centered card. On a phone
 * it docks to the bottom edge as a sheet, so the button sits under the thumb and
 * the app shows above it. The strip and the icons are decoration, hidden from
 * screen readers: the heading names the dialog and the three lines describe it.
 */
function DemoWelcome({ name, title, date, orgDescription, stopCount, onClose, onTour }: {
  name: string; title: string | null; date: string
  /** The seed's line about the organization, said after its name. Absent: nothing follows the name. */
  orgDescription?: string
  /** How many stops the seed's tour has. Zero: no tour, and the one button reads "Start exploring". */
  stopCount: number
  onClose: () => void
  onTour: () => void
}) {
  const { config } = useConfig()
  // The primary button: the tour when there is one, else "Start exploring".
  const startRef = useRef<HTMLButtonElement>(null)
  const hasTour = stopCount > 0
  const org = demoOrgName(associationNameNow(config))
  const sheet = useIsBreakpoint('max', 768)
  const gutter = sheet ? 20 : 28
  const lines: { icon: string; text: ReactNode }[] = [
    { icon: 'groups', text: <>You're <strong style={{ fontWeight: fontWeight.semibold }}>{name}</strong>{title ? `, ${title}` : ''} at the fictional {org}{orgDescription ? `, ${orgDescription}` : ''}.</> },
    { icon: 'gavel', text: <>The bills are real, frozen at <strong style={{ fontWeight: fontWeight.semibold }}>{date}</strong>.</> },
    { icon: 'autorenew', text: <>Click anything. Changes reset every few hours.</> },
  ]

  return (
    <Dialog
      onClose={onClose}
      labelledBy="demo-welcome-title"
      describedBy="demo-welcome-description"
      initialFocus={startRef}
      align={sheet ? 'bottom' : 'center'}
      // A short screen scrolls inside the card, so the button is always
      // reachable. The max height is the class's (mobile.css): it needs 100dvh
      // with a 100vh fallback, which an inline style cannot say. On a phone,
      // demo-welcome-sheet adds the home indicator's inset under the button.
      cardClassName={sheet ? 'demo-welcome-card demo-welcome-sheet' : 'demo-welcome-card'}
      cardStyle={{
        width: sheet ? '100%' : 520,
        maxWidth: sheet ? '100%' : undefined,
        borderRadius: sheet ? '20px 20px 0 0' : radius.xl,
        padding: 0,
        overflowY: 'auto',
        boxSizing: 'border-box',
      }}
    >
      <div
        data-testid="demo-welcome-masthead"
        aria-hidden="true"
        style={{
          background: color.brandNavy,
          borderBottom: `3px solid ${color.accentAmber}`,
          padding: sheet ? '18px 20px 16px' : '20px 28px',
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        }}
      >
        <Wordmark dark size={sheet ? 22 : 26} />
        <span
          style={{
            background: color.accentAmber, color: color.brandNavy,
            borderRadius: radius.pill, padding: '6px 9px',
            fontSize: fontSize.sm, fontWeight: fontWeight.bold, letterSpacing: '0.08em', textTransform: 'uppercase', lineHeight: 1,
          }}
        >
          Demo
        </span>
      </div>
      <div className="demo-welcome-body" style={{ padding: `${sheet ? 22 : 26}px ${gutter}px ${sheet ? 20 : 28}px` }}>
        <h2
          id="demo-welcome-title"
          style={{ fontFamily: BRAND_FONT, fontSize: sheet ? fontSize.xxxl : 24, fontWeight: fontWeight.heavy, letterSpacing: '-0.01em', lineHeight: 1.2, color: color.textPrimary, margin: '0 0 18px' }}
        >
          Welcome to {PRODUCT_NAME}, your team's platform for legislative action.
        </h2>
        <div id="demo-welcome-description">
        <p style={{ margin: '0 0 18px', fontSize: fontSize.base, lineHeight: 1.55, color: color.textPrimary }}>
          {PRODUCT_NAME} watches state legislatures and Congress for advocacy groups, associations, and government-affairs teams. It finds the bills that matter to you, summarizes them in plain English, and gives your team a place to discuss and prioritize them.
        </p>
        <ul id="demo-welcome-lines" style={{ listStyle: 'none', margin: '0 0 24px', padding: 0, display: 'grid', gap: 14 }}>
          {lines.map((line) => (
            <li key={line.icon} style={{ display: 'flex', gap: 14, alignItems: 'flex-start', fontSize: fontSize.base, lineHeight: 1.5, color: color.textPrimary }}>
              <span
                data-testid="demo-welcome-icon"
                style={{ flex: 'none', width: 34, height: 34, borderRadius: '50%', background: color.claimHoverBg, color: color.textAmberDark, display: 'grid', placeItems: 'center' }}
              >
                <span className="material-symbols-outlined" aria-hidden="true" style={{ fontSize: fontSize.xxl }}>{line.icon}</span>
              </span>
              <span style={{ paddingTop: 6 }}>{line.text}</span>
            </li>
          ))}
        </ul>
        </div>
        <div style={{ display: 'flex', flexDirection: sheet ? 'column-reverse' : 'row', justifyContent: 'flex-end', alignItems: sheet ? 'stretch' : 'center', gap: 10 }}>
          {hasTour && (
            <button
              type="button"
              onClick={onClose}
              style={{
                background: 'none', color: color.billBadgeNavy, width: sheet ? '100%' : undefined,
                border: `1px solid ${color.borderStrong}`, borderRadius: radius.lg, padding: sheet ? '15px 20px' : '12px 18px',
                fontSize: sheet ? fontSize.lg : fontSize.base, fontWeight: fontWeight.semibold, fontFamily: 'inherit', cursor: 'pointer',
              }}
            >
              Explore on my own
            </button>
          )}
          <button
            ref={startRef}
            type="button"
            onClick={hasTour ? onTour : onClose}
            style={{
              background: color.billBadgeNavy, color: color.textOnFill,
              width: sheet ? '100%' : undefined,
              border: 'none', borderRadius: radius.lg, padding: sheet ? '15px 20px' : '12px 20px',
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 8,
              fontSize: sheet ? fontSize.lg : fontSize.base, fontWeight: fontWeight.semibold, fontFamily: 'inherit', cursor: 'pointer',
            }}
          >
            {hasTour ? <><span>Show me around</span>{' '}<span style={{ fontWeight: fontWeight.normal, opacity: 0.85, fontSize: fontSize.sm }}>{stopCount === 1 ? '1 stop' : `${stopCount} stops`}</span></> : 'Start exploring'}
            <span className="material-symbols-outlined" aria-hidden="true" style={{ fontSize: fontSize.xl }}>arrow_forward</span>
          </button>
        </div>
      </div>
    </Dialog>
  )
}
