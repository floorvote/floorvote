/**
 * How an instance credits the legislative data it shows. Each provider
 * declares its own (`Provider.attribution`, central/src/providers/types.ts),
 * central tells an instance which providers its states come from, and the
 * web footer renders them on one line, so a provider adds no web code.
 */
export interface DataAttribution {
  /** The publisher or service credited, as it reads in "Data: <name>". */
  name: string
  /** Where the credit links. */
  url: string
  /**
   * One plain sentence explaining the license to a member, shown on hover and to screen readers on the
   * license link. Only a credit with a `license` displays it.
   */
  note?: string
  /** The license the data is under, when it has one that asks for credit. Linked after the name. */
  license?: { name: string; url: string }
}

/** One provider's credit as an instance receives it. */
export interface ProviderCredit extends DataAttribution {
  /** The provider's id. */
  id: string
}

/** The credits an instance shows: one per provider that owns a state it covers (GET /config `attribution`). */
export interface Attribution {
  providers: ProviderCredit[]
}

/**
 * LegiScan's credit. It is the default provider's, so an instance that has
 * not heard from central yet shows it: LegiScan's CC BY 4.0 license asks for
 * credit wherever its data appears, and a self-hosted instance on LegiScan
 * alone must never lose the line.
 */
export const LEGISCAN_ATTRIBUTION: DataAttribution = {
  name: 'LegiScan',
  url: 'https://legiscan.com',
  note: 'Legislative data comes from LegiScan under the Creative Commons Attribution 4.0 license, which allows anyone to reuse it with credit.',
  license: { name: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/' },
}

/**
 * The credit for Congress's bill data on GovInfo. The data is the Library of
 * Congress's Bill Status data, the same data Congress.gov shows, and GovInfo
 * is only the bulk channel. It reads short, like LegiScan's, and public
 * domain data asks for no license link. The govinfo provider declares it and
 * the demo seed uses it, so the two cannot drift.
 */
export const GOVINFO_ATTRIBUTION: DataAttribution = {
  name: 'Congress.gov',
  url: 'https://www.congress.gov',
}

/** Where a provider's credit sits in the line: Congress's, then LegiScan's, then the rest. */
const CREDIT_RANK: Record<string, number> = { govinfo: 0, legiscan: 1 }

/**
 * The credits in the order the footer reads them: Congress.gov first, then
 * LegiScan, then each state's own provider by the name a reader sees. Central
 * sends them in this order, and the footer sorts again, so a demo seed or an
 * instance holding a list from an older central reads the same. Returns a new list.
 */
export function orderCredits<T extends ProviderCredit>(credits: readonly T[]): T[] {
  const rank = (c: T) => CREDIT_RANK[c.id] ?? 2
  return [...credits].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
}
