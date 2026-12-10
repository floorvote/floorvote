// The provider table on the published "Using data directly from legislatures"
// page, rendered from the provider registry.
//
// The page itself is written by hand. Only the table between its two marker
// comments is generated: scripts/gen-state-coverage.ts rewrites it, and the
// drift test beside this file fails CI when the committed table no longer
// matches the providers' own declarations. CODEOWNERS is generated the same
// way, in scripts/lib/codeowners.ts.

import type { Provider } from '../../central/src/providers'
import { DEFAULT_RAW_HOURS_ET, defaultFullHours } from '../../central/src/lib/sync-schedule'

/** The page that holds the generated table. */
export const PAGE_PATH = 'docs/content/setup/legislature-data.md'

/** The comments that bracket the generated table on the page. */
export const TABLE_START = '<!-- provider-table:start. Generated from central/src/providers: change a provider, then run `npm run gen:state-coverage`. -->'
export const TABLE_END = '<!-- provider-table:end -->'

/** The jurisdictions LegiScan covers: the 50 states, DC, and Congress (which LegiScan calls "US"). */
export const STATES: Readonly<Record<string, string>> = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado',
  CT: 'Connecticut', DE: 'Delaware', DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia',
  HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky',
  LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota',
  MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire',
  NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota',
  OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina',
  SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia',
  WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming', US: 'United States (Congress)',
}

/** Where a provider's code lives, which is where its maintainers work. */
export const providerSourceUrl = (id: string) => `https://github.com/floorvote/floorvote/tree/main/central/src/providers/${id}`

/** What a provider with no `states` covers. */
export const ALL_COVERAGE = 'All 50 states, the District of Columbia, and Congress'

const handleLink = (handle: string) => `[@${handle}](https://github.com/${handle})`

/** A provider's states as a row shows them: "Maryland (MD)". */
function statesOf(provider: Provider): string {
  return (provider.states ?? []).map(code => `${STATES[code]} (${code})`).join(', ')
}

/** A provider's API keys as its row shows them, each linked to where a deployer gets it. */
function keysOf(provider: Provider): string {
  const keys = provider.coverage.keys ?? []
  if (keys.length === 0) return 'None'
  return keys
    .map(k => k.adds ? `Optional: [\`${k.name}\`](${k.signUp}) adds ${k.adds}` : `[\`${k.name}\`](${k.signUp})`)
    .join('<br>')
}

/** The star on a provider that fully ingests only tracked bills (no `ingestAll`), and the note under the table that explains it. */
const starOf = (provider: Provider) => provider.ingestAll ? '' : '\\*'
export const STAR_NOTE = '\\* For bills no team tracks, this provider keeps only the status and latest action. A provider with no star keeps every bill\'s history, sponsors, votes, and text.'

/**
 * How often a session with default hours syncs: the provider's full passes, and for one that lists change hashes
 * the raw passes between them, which refresh only tracked bills.
 */
function syncsOf(provider: Provider): string {
  const full = defaultFullHours(provider).length
  if (full === 24) return 'Every hour'
  const lighter = provider.listChangeHashes ? `, and ${DEFAULT_RAW_HOURS_ET.length} lighter checks of tracked bills` : ''
  return `${full} times a day${lighter}`
}

/** The table's Markdown, LegiScan first. */
export function renderProviderTable(providers: readonly Provider[]): string {
  const row = (p: Provider, states: string) =>
    `| ${p.displayName}${starOf(p)} | [\`${p.id}\`](${providerSourceUrl(p.id)}) | ${states} | ${keysOf(p)} | ${syncsOf(p)} | ${p.coverage.maintainers.map(handleLink).join(', ')} |`
  const direct = providers.filter(p => p.states)
  const federal = direct.filter(p => p.states!.includes('US'))
  const states = direct
    .filter(p => !p.states!.includes('US'))
    .sort((a, b) => statesOf(a).localeCompare(statesOf(b)))
  return [
    '| Provider | ID | Covers | API key | Syncs | Maintainers |',
    '| --- | --- | --- | --- | --- | --- |',
    ...providers.filter(p => !p.states).map(p => row(p, ALL_COVERAGE)),
    ...federal.map(p => row(p, statesOf(p))),
    ...states.map(p => row(p, statesOf(p))),
    ...(providers.some(p => starOf(p)) ? ['', STAR_NOTE] : []),
  ].join('\n')
}

/** The page with its table replaced by a fresh one. Throws when the page has lost its markers. */
export function withProviderTable(page: string, providers: readonly Provider[]): string {
  const start = page.indexOf(TABLE_START)
  const end = page.indexOf(TABLE_END)
  if (start < 0 || end < start) throw new Error(`${PAGE_PATH} has lost its provider-table markers`)
  return `${page.slice(0, start + TABLE_START.length)}\n${renderProviderTable(providers)}\n${page.slice(end)}`
}
