// What a dated demo's welcome and tour say (#1284): the organization line the seed adds and the
// tour's stops. They arrive from GET /config (`demoWelcome`, `demoTour`) or, before config has
// answered, from the page's own tag (lib/demoBootstrap.ts). Both are read here, defensively: a
// stop that is not usable (an anchor this build does not know, say) is dropped, so a newer API
// never breaks an older page and a tour never points at nothing.
import { TOUR_ANCHORS } from '../../../shared/demoGuide'
import type { DemoTourClosing, DemoTourStop, DemoWelcomeFacts } from '../../../shared/demoGuide'
import type { AppConfig } from '../context/ConfigContext'
import { demoBootstrap } from './demoBootstrap'

export type DemoGuide = { welcome: DemoWelcomeFacts; tour: DemoTourStop[]; closing?: DemoTourClosing }

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const text = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''

function parseStop(raw: unknown): DemoTourStop | null {
  if (!isObject(raw)) return null
  const { anchor, heading, body, path } = raw
  if (typeof anchor !== 'string' || !(TOUR_ANCHORS as readonly string[]).includes(anchor)) return null
  if (!text(heading) || !text(body)) return null
  if (path !== undefined && !(typeof path === 'string' && path.startsWith('/'))) return null
  const { hoverNote, touchNote, spotlight } = raw
  return {
    anchor: anchor as DemoTourStop['anchor'], heading, body,
    ...(text(hoverNote) ? { hoverNote } : {}),
    ...(text(touchNote) ? { touchNote } : {}),
    ...(spotlight === false ? { spotlight: false as const } : {}),
    ...(path !== undefined ? { path } : {}),
  }
}

/** A link of the closing card: a label and an absolute http(s) address (a link that leaves the demo, never a script). */
function parseLink(raw: unknown): { label: string; url: string } | null {
  if (!isObject(raw) || !text(raw.label) || typeof raw.url !== 'string') return null
  try {
    const u = new URL(raw.url)
    return u.protocol === 'https:' || u.protocol === 'http:' ? { label: raw.label, url: raw.url } : null
  } catch {
    return null
  }
}

/** The card that closes the tour, or null when any part of it is missing or unusable: the tour then just ends. */
function parseClosing(raw: unknown): DemoTourClosing | null {
  if (!isObject(raw)) return null
  const { heading, body, button } = raw
  const learnMore = parseLink(raw.learnMore)
  const contact = parseLink(raw.contact)
  if (!text(heading) || !text(body) || !text(button) || !learnMore || !contact) return null
  return { heading, body, button, learnMore, contact }
}

/** The welcome line and tour stops in `raw` (`{ welcome, tour }`), or none of either. Never throws. */
export function parseDemoGuide(raw: unknown): DemoGuide {
  if (!isObject(raw)) return { welcome: {}, tour: [] }
  const welcome: DemoWelcomeFacts = isObject(raw.welcome) && text(raw.welcome.orgDescription) ? { orgDescription: raw.welcome.orgDescription.trim() } : {}
  const tour = Array.isArray(raw.tour) ? raw.tour.map(parseStop).filter((s): s is DemoTourStop => s !== null) : []
  const closing = parseClosing(raw.tourClosing)
  return { welcome, tour, ...(closing ? { closing } : {}) }
}

/** Config's guide once it has answered, else the page's own. */
export function demoGuideNow(config: AppConfig | null): DemoGuide {
  if (config) return parseDemoGuide({ welcome: config.demoWelcome, tour: config.demoTour, tourClosing: config.demoTourClosing })
  return demoBootstrap()?.guide ?? { welcome: {}, tour: [] }
}
