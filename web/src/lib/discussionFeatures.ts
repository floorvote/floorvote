export * from '../../../shared/discussionFeatures'

import { ALL_DISCUSSION_ON, type DiscussionFeature, type DiscussionFeatures } from '../../../shared/discussionFeatures'

/** Whether a team discussion feature is on, from `GET /config`'s `discussion`. Missing reads as on, as the server reads it. */
export function discussionOn(discussion: Partial<DiscussionFeatures> | undefined, feature: DiscussionFeature): boolean {
  return (discussion ?? ALL_DISCUSSION_ON)[feature] !== false
}
