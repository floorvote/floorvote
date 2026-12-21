// What a dated demo's welcome and tour say (#1284): the organization line the seed adds and the
// tour's stops. They arrive from GET /config (`demoWelcome`, `demoTour`) or, before config has
// answered, from the page's own tag (lib/demoBootstrap.ts). Both are read here, defensively: a
// stop that is not usable (an anchor this build does not know, say) is dropped, so a newer API
// never breaks an older page and a tour never points at nothing.
import { TOUR_ANCHORS } from '../../../shared/demoGuide'
import type { DemoTourStop, DemoWelcomeFacts } from '../../../shared/demoGuide'
import type { AppConfig } from '../context/ConfigContext'
import { demoBootstrap } from './demoBootstrap'

export type DemoGuide = { welcome: DemoWelcomeFacts; tour: DemoTourStop[] }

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

/** The welcome line and tour stops in `raw` (`{ welcome, tour }`), or none of either. Never throws. */
export function parseDemoGuide(raw: unknown): DemoGuide {
  if (!isObject(raw)) return { welcome: {}, tour: [] }
  const welcome: DemoWelcomeFacts = isObject(raw.welcome) && text(raw.welcome.orgDescription) ? { orgDescription: raw.welcome.orgDescription.trim() } : {}
  const tour = Array.isArray(raw.tour) ? raw.tour.map(parseStop).filter((s): s is DemoTourStop => s !== null) : []
  return { welcome, tour }
}

/** Config's guide once it has answered, else the page's own. */
export function demoGuideNow(config: AppConfig | null): DemoGuide {
  if (config) return parseDemoGuide({ welcome: config.demoWelcome, tour: config.demoTour })
  return demoBootstrap()?.guide ?? { welcome: {}, tour: [] }
}
