// The discussion module: comments (with their reactions, attachments, notifications, and mutes) and member votes
// (#1172). Code outside src/discussion/ reaches those tables only through this file, so every read can honor the
// instance's discussion setting in one place. The boundary is checked by eslint-discussion-boundary.mjs.
export { DISCUSSION_OFF, discussionOn, type DiscussionEnv } from './setting'
export { membersOwnDiscussion, myDiscussedBillIds, voteCountsByMember } from './reads'
export { groupVotes, loadVotedInGroups, myGroupVote } from './votes'
export { listCommentRows, listVoteRows } from './listRows'
export { DISCUSSION_FEED_TYPES, hiddenFeedTypes } from './feed'
export { clearDiscussionStatements, seedDiscussionBatches, type SeedBillRef } from './demoSeed'
export { discussedBillIdTerms, discussionTotals, type DiscussionTotals } from './stats'
export {
  DISCUSSION_EXPORT_TABLES, discussedBillIdsForExport, exportDiscussionPage, isDiscussionExportTable, type DiscussionExportTable,
} from './export'
export { firstCommentTimes, loadBillPageDiscussion, type BillPageComment, type BillPageDiscussion } from './billPage'
export {
  billHasDiscussion, billsWithDiscussion, clearAllDiscussion, deleteDiscussionOfDeletedBills, deleteMembersDiscussion,
  deleteDiscussionOfBills, discussionCounts, engagementCondition, moveDiscussionToBill,
} from './maintenance'
export {
  attachmentsEnabled, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS_PER_COMMENT, purgeAttachments, removeFilesOfDeletedComments,
} from './attachments'
export { renderMentionEmail } from './mentions'
export { muteBillPageUrl, renderReplyEmail } from './replies'
export { commentsApiRouter } from './routes/comments'
export { attachmentsRouter } from './routes/attachments'
export { notificationsRouter } from './routes/notifications'
export { muteLinkRouter } from './routes/muteLink'
export { registerBillDiscussionRoutes } from './routes/billDiscussion'
