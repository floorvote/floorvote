import { datedDemo, datedDemoGuide } from './demoClock'
import { readAssociationName } from './associationName'
import { getDb } from '../db/client'
import type { Env } from '../types'
import { errorText } from '../../../shared/errorText'

/**
 * What a dated demo's first render needs before GET /config answers (#1139): the demo date, the
 * offset in days, and the organization name the welcome shows. The tenant Worker writes them into
 * the app's HTML as <meta> tags, so the marker is in the first paint and the page does not
 * remount when the offset arrives. GET /config stays the source of truth and its values win.
 *
 * Meta tags, not an inline script: the page's CSP is script-src 'self'.
 * Every other instance, and an undated demo, gets the HTML untouched.
 */
export const DEMO_META = { date: 'fv-demo-date', offsetDays: 'fv-demo-offset-days', org: 'fv-demo-org', guide: 'fv-demo-guide' } as const

export async function withDemoBootstrap(res: Response, env: Env): Promise<Response> {
  const dated = datedDemo(env)
  if (!dated || !(res.headers.get('content-type') ?? '').includes('text/html')) return res
  // The tags are a head start and GET /config still answers, so a failed read serves the page as it is.
  let org: string
  try {
    org = await readAssociationName(env, getDb(env.DB))
  } catch (err) {
    console.error('[demo-bootstrap] organization name unreadable; page served without the tags', errorText(err), err)
    return res
  }
  const guide = datedDemoGuide(env)
  const tag = (name: string, content: string) => `<meta name="${name}" content="${escapeAttr(content)}">`
  const tags = tag(DEMO_META.date, dated.date) + tag(DEMO_META.offsetDays, String(dated.offsetDays)) + tag(DEMO_META.org, org)
    // The welcome line and the tour stops, as JSON (#1284), so the welcome is whole in the first paint.
    + (guide.welcome || guide.tour || guide.tourClosing ? tag(DEMO_META.guide, JSON.stringify(guide)) : '')
  return new HTMLRewriter()
    .on('head', { element(head) { head.append(tags, { html: true }) } })
    .transform(res)
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}
