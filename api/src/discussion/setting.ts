import type { Env } from '../types'

/** The env keys the discussion setting reads. */
export type DiscussionEnv = Pick<Env, 'DEMO_MODE' | 'DISCUSSION_FEATURES'>

/** The value of `DISCUSSION_FEATURES` that turns team discussion off, as the docs give it. */
export const DISCUSSION_OFF = 'off'

/** Every value that turns it off, in any case and with spaces trimmed: `"off"`, and the ways people write false. */
const OFF_VALUES: ReadonlySet<string> = new Set([DISCUSSION_OFF, 'false', '0', 'no'])

/**
 * Whether this instance shows team discussion: comments (with their reactions, attachments, notifications, and
 * mutes) and member votes (#1172). Whoever runs the instance turns it off with the deploy var
 * `DISCUSSION_FEATURES = "off"`. Off, every read in this module returns nothing and every discussion route
 * refuses, but nothing stored is deleted, so setting it back shows everything again. A demo always shows it.
 */
export function discussionOn(env: DiscussionEnv): boolean {
  if (env.DEMO_MODE === 'true') return true
  // String(): an unquoted `DISCUSSION_FEATURES = false` in wrangler.toml arrives as a boolean, not text.
  return !OFF_VALUES.has(String(env.DISCUSSION_FEATURES ?? '').trim().toLowerCase())
}
