// Barril: a API pública de comunidades vive em ./communities/*.ts (sem mudança de comportamento).
export { CommunityError } from './communities/shared.ts';
export type { Community, CommunityMessage, CommunityReply, CommunityRole, Membership, MemberState, Room, Visibility } from './communities/shared.ts';
export { containsLink, countLinks, messageLimit, normalizeText, slugify, validateInput } from './communities/rules.ts';
export type { CommunityInput } from './communities/rules.ts';
export { communityNews, getCommunity, history, historyPage, listBlocks, listCommunities, listMembers, listRooms, messagesAfter, readable } from './communities/queries.ts';
export type { CatalogFilter, CommunityNews } from './communities/queries.ts';
export { createCommunity, joinCommunity, leaveCommunity, setVisibility } from './communities/membership.ts';
export { createRoom, removeMessage, sendCommunityMessage } from './communities/rooms.ts';
export {
  decideReport, moderate, moderationActions, moderationQueue, myReports, reportCommunity, reportDecisions, reportReasons, setBlock
} from './communities/moderation.ts';
export type { ModerationAction, QueueReport, ReportDecision } from './communities/moderation.ts';
export { attachCommunityReactions, loadCommunityReactions, toggleCommunityReaction } from './communities/reactions.ts';
export type { ReactionKind, ReactionResult } from './communities/reactions.ts';
export { createReply, editReply, listReplies, replyPage, maxRepliesPerThread, removeReply, replyCounts, threadRoot, validId } from './communities/threads.ts';
export type { ReplyHome, ThreadRoot } from './communities/threads.ts';
export { listCommunityPins, setCommunityPin } from './communities/pins.ts';
export type { CommunityPin } from './communities/pins.ts';
