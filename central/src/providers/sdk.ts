/**
 * Everything provider code may import from central: the provider interface and
 * shapes, and the core helpers a provider needs to talk to its API. ESLint
 * stops a provider from importing anything else in central, so when a provider
 * truly needs another helper, export it from here instead of reaching past.
 */
export type * from './types'
export { GOVINFO_ATTRIBUTION, LEGISCAN_ATTRIBUTION } from '../../../shared/dataAttribution'
export { httpUrl } from '../../../shared/httpUrl'
export { errorText } from '../../../shared/errorText'
export { anyMarkPattern, markSelector, renderMark, type MarkName } from '../../../shared/renderMarks'
export { rateLimitedFetch } from '../lib/rateLimitedFetch'
export { sha256Hex } from '../lib/sha256'
export { htmlToText } from '../lib/htmlToText'
export { parseXml, XmlError, type XmlNode } from '../lib/xml'
export { readZip, ZipError } from '../lib/zip'
export { openRemoteZip, readRemoteEntry, type RangeFetch, type RemoteZip, type RemoteZipEntry } from '../lib/remoteZip'

/** Every hour of the day, for a provider's `fullHoursEt` when a full pass is cheap enough to run hourly. */
export const EVERY_HOUR_ET: readonly number[] = Array.from({ length: 24 }, (_, h) => h)
