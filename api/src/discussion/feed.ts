// The feed events that carry discussion: a comment's event holds its preview, and a vote milestone counts votes.
// With discussion off the feed, the digest, and the export leave them out, and a stored comment's event counts as
// no engagement with its bill (routes/feed.ts, lib/noPriorityRow.ts).
import type { FeedEvent } from '../../../shared/feedUtils'
import { discussionOn, type DiscussionEnv } from './setting'

export const DISCUSSION_FEED_TYPES = ['comment_added', 'vote_milestone'] as const satisfies readonly FeedEvent['type'][]

/** The feed event types to leave out: the discussion ones while discussion is off, else none. */
export function hiddenFeedTypes(env: DiscussionEnv): FeedEvent['type'][] {
  return discussionOn(env) ? [] : [...DISCUSSION_FEED_TYPES]
}
