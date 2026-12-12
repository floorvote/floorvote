import type { Env } from '../types'

/** The env keys the discussion setting reads. */
export type DiscussionEnv = Pick<Env, 'DEMO_MODE'>

/**
 * Whether this instance shows team discussion: comments (with their reactions, attachments, notifications, and
 * mutes) and member votes (#1172). Every read in this module asks it first and returns nothing when it is false.
 *
 * Always true for now. The deploy setting that turns discussion off arrives in its own change, so this one moves
 * no behavior.
 */
export function discussionOn(_env: DiscussionEnv): boolean {
  return true
}
