import { getBill, getBillText, getDatasetList, getDatasetRaw, getMasterListBySession, getMasterListRaw, getSessionList } from './client'
import { vocabulary } from './vocabulary'
import { withSequence } from './sessionSequence'
import { LEGISCAN_ATTRIBUTION, httpUrl, type Provider } from '../sdk'

/**
 * LegiScan, the default provider: one API for every state, paid for out of a
 * monthly call budget. Every call is logged under its LegiScan op name, which
 * is what the dashboard's budget panels count. Central's ids are LegiScan's.
 */
export const legiscan: Provider<'LEGISCAN_API_KEY'> = {
  id: 'legiscan',
  displayName: 'LegiScan',
  // Shared with the tenant API, which shows it until central has answered.
  attribution: LEGISCAN_ATTRIBUTION,
  coverage: {
    maintainers: ['wtadler'],
    keys: [{ name: 'LEGISCAN_API_KEY', signUp: 'https://legiscan.com/legiscan' }],
  },
  envKeys: ['LEGISCAN_API_KEY'],

  // Each special's sequence comes from its name, else its id order in its year (sessionSequence.ts).
  listSessions: async (state, ctx) =>
    withSequence(await getSessionList(state, ctx.env.LEGISCAN_API_KEY, () =>
      ctx.logCall('getSessionList', { state }))),

  listMeasures: ({ sessionId }, ctx) =>
    getMasterListBySession(sessionId, ctx.env.LEGISCAN_API_KEY, () =>
      ctx.logCall('getMasterListBySession', { sessionId })),

  listChangeHashes: ({ sessionId }, ctx) =>
    getMasterListRaw(sessionId, ctx.env.LEGISCAN_API_KEY, () =>
      ctx.logCall('getMasterListRaw', { sessionId })),

  fetchMeasure: ({ billId }, ctx) =>
    getBill(billId, ctx.env.LEGISCAN_API_KEY, () =>
      ctx.logCall('getBill', { billId })),

  // getBillText is keyed on doc_id, not bill_id, so a bill with four text
  // versions costs four calls. Its bytes are exactly what LegiScan catalogued,
  // which is why core can check them against text_hash.
  async fetchDocument(docId, ctx) {
    const text = await getBillText(docId, ctx.env.LEGISCAN_API_KEY, () =>
      ctx.logCall('getBillText', { docId }))
    return { bytes: base64ToBytes(text.doc).buffer as ArrayBuffer, mime: text.mime, size: text.text_size }
  },

  vocabulary,

  // getBill's calendar entries carry no event id, and every subscriber's
  // calendar UIDs are built from the identity they've always had.
  legacyCalendarIdentity: true,

  // Of LegiScan's progress events, 1 to 6 are the statuses a bill carries
  // (Introduced, Engrossed, Enrolled, Passed, Vetoed, Failed). 7 to 12 appear
  // in the progress array only (docs/internal/legiscan-api.md).
  statusProgress: [1, 2, 3, 4, 5, 6],

  personUrl: ({ state, name, peopleId }) =>
    `https://legiscan.com/${state}/people/${name.replace(/ /g, '-')}/id/${peopleId}`,

  // The legislature's own bio page, else Ballotpedia: both are already stored
  // with the person, so a link costs no LegiScan call. The legiscan.com page
  // above is only a sponsor's last resort.
  profileUrl: ({ bio, ballotpedia }) => {
    const page = ballotpedia?.trim()
    return httpUrl(bio?.social?.biography) ?? (page ? `https://ballotpedia.org/${encodeURIComponent(page)}` : null)
  },

  // getBill carries only roll call totals, and getRollCall costs a call per
  // roll call. The weekly bulk dataset holds every getRollCall record for a
  // session, so a session's member votes cost one download. Its getBill
  // records also refresh subjects LegiScan adds without moving a change_hash.
  listVoteDatasets: async (state, ctx) =>
    (await getDatasetList(state, ctx.env.LEGISCAN_API_KEY, () =>
      ctx.logCall('getDatasetList', { state })))
      .map(d => ({
        sessionId: d.session_id, hash: d.dataset_hash, key: d.access_key,
        ...(d.dataset_date ? { date: d.dataset_date } : {}),
      })),

  fetchVoteDataset: ({ sessionId, key }, ctx) =>
    getDatasetRaw(sessionId, key, ctx.env.LEGISCAN_API_KEY, () =>
      ctx.logCall('getDatasetRaw', { sessionId })),
}

/** Decode base64 (as LegiScan returns document bytes) without Node Buffer. */
function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}
