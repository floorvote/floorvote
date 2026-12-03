import { useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { color, fontSize, fontWeight, radius } from '../styles/tokens'
import { primaryButtonColors } from '../styles/primaryButton'
import { PRODUCT_NAME } from '../../../shared/brand'
import { useAuth } from '../hooks/useAuth'
import { useConfig } from '../context/ConfigContext'
import { useIsBreakpoint } from '../hooks/use-is-breakpoint'
import { formatLongDate, formatShortDate } from '../lib/calendarDate'
import { demoOrgName } from '../lib/demoDate'
import { demoSnapshotKey, rememberWelcomeClosed, welcomeSeenRecently } from '../lib/demoWelcomeSeen'
import { DEFAULT_ORG_NOUN, titleCase } from '../lib/orgNoun'
import { Dialog } from './ui/Dialog'

// What a dated demo (#1132) shows in place of the dismissible banner: a welcome
// screen and a marker that stays. The welcome opens on a first visit, again 7
// days after the visitor last closed it, again for a new snapshot
// (lib/demoWelcomeSeen.ts), and whenever the visitor presses the marker.
// App.tsx renders this only when the instance is a demo and config carries a
// demo date.

// The word "Demo" as the marker and the welcome both show it, so the strip
// reads as the same thing the welcome introduced.
const DEMO_LABEL: CSSProperties = {
  background: color.brandNavy,
  color: color.accentAmber,
  borderRadius: radius.sm,
  padding: '1px 7px',
  fontWeight: fontWeight.bold,
  letterSpacing: '0.02em',
}

export function DatedDemoNotice({ demoDate }: { demoDate: string }) {
  const { user } = useAuth()
  const { config } = useConfig()
  const snapshot = demoSnapshotKey(demoDate, config)
  // Read once, when the page loads. Date.now(), not the display clock: see lib/demoWelcomeSeen.ts.
  const [open, setOpen] = useState(() => !welcomeSeenRecently(snapshot, Date.now()))
  const date = formatLongDate(demoDate)

  function closeWelcome() {
    rememberWelcomeClosed(snapshot, Date.now())
    setOpen(false)
  }

  return (
    <>
      <DemoMarker name={user?.name} demoDate={demoDate} onOpenWelcome={() => setOpen(true)} />
      {/* Waits for the signed-in member, so the welcome never opens without a name. */}
      {open && user && <DemoWelcome name={user.name} title={user.title} date={date} onClose={closeWelcome} />}
    </>
  )
}

/**
 * The permanent one-line marker. It sits in the column flow above the page, as
 * the banner does, so it is in view on every page without covering a control,
 * and the scroll containers below it keep their own sticky headers. Honey with
 * navy text: the one fill the page uses for no surface of its own, in either
 * color mode. It is one button that reopens the welcome, with no way to remove
 * it, and no live region: it is read once, in place.
 */
function DemoMarker({ name, demoDate, onOpenWelcome }: { name: string | undefined; demoDate: string; onOpenWelcome: () => void }) {
  const narrow = useIsBreakpoint('max', 768)
  const viewing = name ? `Viewing as ${name}. ` : ''
  // A phone's one line has room for the short form only.
  const record = narrow ? `Record as of ${formatShortDate(demoDate)}.` : `Legislative record as of ${formatLongDate(demoDate)}.`
  return (
    <button
      type="button"
      className="demo-marker"
      data-testid="demo-marker"
      onClick={onOpenWelcome}
      // The visible words, then what pressing it does. The long form either way.
      aria-label={`Demo. ${viewing}Legislative record as of ${formatLongDate(demoDate)}. About this demo`}
      title="About this demo"
      style={{
        background: color.accentAmber,
        color: color.brandNavy,
        border: 'none',
        margin: 0,
        width: '100%',
        fontFamily: 'inherit',
        cursor: 'pointer',
        padding: narrow ? '5px 8px' : '6px 16px',
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'center',
        gap: narrow ? '2px 6px' : '2px 8px',
        fontSize: narrow ? fontSize.sm : fontSize.base,
        fontWeight: narrow ? fontWeight.medium : fontWeight.semibold,
        lineHeight: 1.4,
        flexShrink: 0,
      }}
    >
      <span style={DEMO_LABEL}>Demo</span>
      <span className="demo-marker-text">{viewing}{record}</span>
    </button>
  )
}

const TERM: CSSProperties = { fontWeight: fontWeight.semibold, color: color.textPrimary }
const DETAIL: CSSProperties = { margin: 0, color: color.textSlate }

function DemoWelcome({ name, title, date, onClose }: { name: string; title: string | null; date: string; onClose: () => void }) {
  const { config } = useConfig()
  const startRef = useRef<HTMLButtonElement>(null)
  const org = demoOrgName(config?.associationName)
  const noun = config?.orgNoun ?? DEFAULT_ORG_NOUN
  const row: CSSProperties = { display: 'grid', gridTemplateColumns: '84px 1fr', gap: 12, padding: '10px 0', borderTop: `1px solid ${color.borderDefault}` }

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
      <div style={{ fontSize: fontSize.sm, marginBottom: 14 }}>
        <span style={DEMO_LABEL} aria-hidden="true">Demo</span>
      </div>
      <h2 id="demo-welcome-title" style={{ fontSize: fontSize.xxl, fontWeight: fontWeight.bold, color: color.textPrimary, margin: '0 0 10px' }}>
        Welcome to the {PRODUCT_NAME} demo
      </h2>
      <div id="demo-welcome-body">
      <p style={{ fontSize: fontSize.base, lineHeight: 1.5, color: color.textPrimary, margin: '0 0 18px' }}>
        You are exploring as {name}{title ? `, ${title}` : ''} at the fictional {org}.
      </p>
      <dl style={{ fontSize: fontSize.base, lineHeight: 1.45, margin: '0 0 22px', borderBottom: `1px solid ${color.borderDefault}` }}>
        <div style={row}>
          <dt style={TERM}>Real</dt>
          <dd style={DETAIL}>The bills and their histories, as of {date}.</dd>
        </div>
        <div style={row}>
          <dt style={TERM}>Fictional</dt>
          <dd style={DETAIL}>{titleCase(`the ${noun}`)} and its discussion.</dd>
        </div>
        <div style={row}>
          <dt style={TERM}>Temporary</dt>
          <dd style={DETAIL}>Anything you change resets every few hours.</dd>
        </div>
      </dl>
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
