import { useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { color, fontSize, fontWeight, radius } from '../styles/tokens'
import { primaryButtonColors } from '../styles/primaryButton'
import { PRODUCT_NAME, PRODUCT_SITE_NAME, PRODUCT_SITE_URL } from '../../../shared/brand'
import { useAuth } from '../hooks/useAuth'
import { useConfig } from '../context/ConfigContext'
import { useIsBreakpoint } from '../hooks/use-is-breakpoint'
import { formatLongDate, formatShortDate } from '../lib/calendarDate'
import { demoOrgName } from '../lib/demoDate'
import { demoBootstrap } from '../lib/demoBootstrap'
import { demoSnapshotKey, rememberWelcomeClosed, welcomeSeenRecently } from '../lib/demoWelcomeSeen'
import { Dialog } from './ui/Dialog'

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
  const date = formatLongDate(demoDate)

  function closeWelcome() {
    rememberWelcomeClosed(snapshot, Date.now())
    setOpen(false)
  }

  return (
    <>
      <DemoMarker demoDate={demoDate} onOpenWelcome={() => setOpen(true)} />
      {/* Waits for the signed-in member, so the welcome never opens without a name. */}
      {open && user && <DemoWelcome name={user.name} title={user.title} date={date} onClose={closeWelcome} />}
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

function DemoWelcome({ name, title, date, onClose }: { name: string; title: string | null; date: string; onClose: () => void }) {
  const { config } = useConfig()
  const startRef = useRef<HTMLButtonElement>(null)
  const org = demoOrgName(associationNameNow(config))
  const paragraph: CSSProperties = { fontSize: fontSize.base, lineHeight: 1.5, color: color.textPrimary, margin: '0 0 12px' }

  return (
    <Dialog
      onClose={onClose}
      labelledBy="demo-welcome-title"
      describedBy="demo-welcome-body"
      initialFocus={startRef}
      // A short screen scrolls inside the card, so the button is always
      // reachable. The max height is the class's (mobile.css): it needs 100dvh
      // with a 100vh fallback, which an inline style cannot say.
      cardClassName="demo-welcome-card"
      cardStyle={{ width: 556, padding: 28, overflowY: 'auto', boxSizing: 'border-box' }}
    >
      <h2 id="demo-welcome-title" style={{ fontSize: fontSize.xxl, fontWeight: fontWeight.bold, color: color.textPrimary, margin: '0 0 14px' }}>
        Welcome to the {PRODUCT_NAME} demo
      </h2>
      <div id="demo-welcome-body" style={{ margin: '0 0 10px' }}>
        <p style={paragraph}>
          You are exploring as {name}{title ? `, ${title}` : ''} at the fictional {org}.
        </p>
        <p style={paragraph}>The bills are real, with bill histories frozen at {date}.</p>
        <p style={paragraph}>Anything you change resets every few hours.</p>
      </div>
      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <button
          ref={startRef}
          onClick={onClose}
          style={{
            ...primaryButtonColors(false),
            border: 'none', borderRadius: radius.md, padding: '9px 18px',
            fontSize: fontSize.base, fontWeight: fontWeight.semibold, fontFamily: 'inherit', cursor: 'pointer',
          }}
        >
          Start exploring
        </button>
      </div>
    </Dialog>
  )
}
