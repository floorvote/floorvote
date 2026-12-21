// What a dated demo (#1139) tells the web beyond its demo date: the line its welcome adds about the
// fictional organization, and the stops of the demo tour it offers. A demo seed declares both
// (api/src/lib/demoSeeds/types.ts), GET /config and the page's own HTML carry them, and the web
// reads them back through web/src/lib/demoGuide.ts.

/**
 * The things a tour stop can point at. Each is a `data-tour` attribute on a component of the app,
 * so a seed names a place and never a CSS selector. Several elements may carry one anchor (the tour
 * spotlights their union): the attribute then holds a space-separated list of names. A new anchor is a new value here and a
 * `data-tour` attribute on the component.
 */
export const TOUR_ANCHORS = ['feed-card', 'bill-summary', 'bill-position', 'bill-comments', 'bill-discussion', 'bills-list', 'calendar'] as const
export type TourAnchor = (typeof TOUR_ANCHORS)[number]

export type DemoTourStop = {
  anchor: TourAnchor
  /** The stop's heading: what it is for the visitor's fictional organization, not what the control is called. */
  heading: string
  body: string
  /** Said after `body` on a device that can hover (a mouse), where a hover does something the stop points out. */
  hoverNote?: string
  /** Said after `body` on a device that cannot hover (a touch screen). */
  touchNote?: string
  /** The page the anchor is on (a path, as the router takes it). Omitted: the page the tour is already on. */
  path?: string
  /**
   * `false` for a stop about a whole page (the Bills page): nothing is spotlit or dimmed, and only the coach mark
   * shows, the page behind it blocked from the pointer as at any stop. The anchor still says the page is ready.
   */
  spotlight?: false
}

/**
 * The card that closes a tour (#1284): after Done on the last stop the tour returns to the Feed, dims it,
 * and shows this. The URLs live here with the copy, so no component hard-codes where the links lead.
 */
export type DemoTourClosing = {
  heading: string
  body: string
  /** The primary button, which closes the card. */
  button: string
  learnMore: { label: string; url: string }
  contact: { label: string; url: string }
}

/** What a seed adds to the demo welcome. */
export type DemoWelcomeFacts = {
  /** Said after the organization's name in the welcome's first line ("a coalition that tracks ..."), with no closing period. */
  orgDescription?: string
}
