// The Notifications page's descriptions, in plain words. The page is each person's own settings, the same for every
// role, so there is one wording for each email.

/** What "digest" means, since the word is the name of the email in people's inboxes. */
export const digestDefinition = (orgNoun: string) => `One email that sums up activity on your ${orgNoun}'s bills.`

// The group is named the way the instance names it (its org noun: team, coalition, association), so these are functions.
/** The prioritized bills part's title, which reads the same in the switch's name. */
export const PRIORITIZED_TITLE = 'Activity on prioritized bills'

/** What the prioritized bills part holds. Without comments while the instance has them turned off (#1172). */
export const prioritizedDescription = (orgNoun: string, discussionOn = true) =>
  `Legislative activity and FloorVote activity, like ${discussionOn ? 'comments and ' : ''}${orgNoun} positions.`

/** What the week ahead email holds, which the admin's day box also uses. */
export const weekAheadDescription = (orgNoun: string) => `Hearings on prioritized bills and events on your ${orgNoun} calendar for the upcoming week.`

/** The hearings card's title: the week ahead email and the short-notice hearing alert share one switch. */
export const hearingsTitle = (orgNoun: string) => `Hearings and ${orgNoun} events`

/**
 * The hearings card's sentence. The day (the phrase "every Friday morning") waits until the app's settings say what
 * it is, so an instance with another day never flashes Friday.
 */
export const hearingsDescription = (orgNoun: string, sentPhrase?: string) =>
  `${weekAheadDescription(orgNoun).slice(0, -1)}${sentPhrase ? `, ${sentPhrase}` : ''}. You'll also get an email right away when a hearing on a prioritized bill is set, moved, or cancelled with less than two business days' notice.`

/** The part's title, which reads the same in the switch's name. */
export const newlyFoundTitle = (orgNoun: string) => `New bills that match your ${orgNoun}'s keywords`

/** The part's title. */
export const VIEWS_TITLE = 'Views you follow'

/** The views line, in three pieces so "Bills page" can link there. */
export const SAVED_VIEWS_DESCRIPTION = {
  before: 'A view is a filtered list of bills. To follow one, click the envelope beside it in the Views menu on the ',
  link: 'Bills page',
  after: '.',
} as const

const MUTE_HINT = 'To stop them on one bill, select “Mute comments” on that bill.'

export const REPLIES_DESCRIPTION = `You get these in FloorVote and by email. ${MUTE_HINT}`

/** Shown instead when the admin turned off email to members: replies still reach FloorVote, but not email. */
export const REPLIES_DESCRIPTION_APP_ONLY = `You get these in FloorVote. ${MUTE_HINT}`

/** The line at the top of the page when the admin turned off email to members. */
export const emailsOffLine = (orgNoun: string) => `Your ${orgNoun} has turned off email to members, so none of these emails are sent.`
