/**
 * The team discussion switches (#1172): features an instance's admins can turn off on the Config page, so FloorVote
 * stops saving what members write and hides the feature. Each is an `association_config` key that reads as on unless
 * saved as false, so an instance that never saved one keeps the feature. Turning one off keeps what is stored, and
 * turning it back on shows it again.
 *
 * An operator can turn all of them off for an instance with the `DISCUSSION_FEATURES = "off"` var, which also hides
 * the switches so no admin can turn them back on. A demo instance keeps every feature on.
 */

/** The features, in the order the Config page lists them. */
export const DISCUSSION_FEATURES = ['notes'] as const
export type DiscussionFeature = (typeof DISCUSSION_FEATURES)[number]

/** The `association_config` key that stores each feature's switch. */
export const DISCUSSION_FEATURE_KEYS: Record<DiscussionFeature, string> = {
  notes: 'notes_enabled',
}

/** Whether each feature is on, after the operator's lock. */
export type DiscussionFeatures = Record<DiscussionFeature, boolean>

/** Every feature on: an instance that never saved a switch, and every demo. */
export const ALL_DISCUSSION_ON: DiscussionFeatures = { notes: true }

/** The var that turns every feature off for an instance and hides the switches, and the one value that does. */
export const DISCUSSION_LOCK_VAR = 'DISCUSSION_FEATURES'
export const DISCUSSION_LOCK_OFF = 'off'
