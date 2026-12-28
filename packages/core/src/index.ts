/**
 * @colophon/core — domain logic. The only place that changes user state, and every change
 * writes its event in the same transaction (CLAUDE.md §5, hook 1).
 */
export type { CoreContext, CoreLimits } from './context';
export { DomainError, isUniqueViolation, type DomainErrorCode } from './errors';
export {
  recordEvents,
  type DomainEvent,
  type EventPayloads,
  type EventSource,
  type EventType,
  type RecordedGroup,
} from './events';
export {
  isRead,
  overrideForMarkRead,
  overrideForMarkUnread,
  watermarkForMarkAllRead,
  type ReadOverride,
} from './read-state';
export { createUser, deleteUser, type CreateUserInput } from './services/accounts';
export {
  RESET_TOKEN_TTL_MS,
  VERIFY_TOKEN_TTL_MS,
  authenticate,
  authenticateSession,
  changePassword,
  createSession,
  deleteAccount,
  endAllSessions,
  endSession,
  getProfile,
  purgeExpiredSessions,
  requestPasswordReset,
  resendVerification,
  resetPassword,
  signUp,
  updateProfile,
  verifyEmail,
  type ActiveSession,
  type AuthContext,
  type NewSession,
  type PasswordHasher,
  type SignUpResult,
} from './services/auth';
export {
  DELETE_TOKEN_TTL_MS,
  SIGN_IN_TOKEN_TTL_MS,
  deleteAccountByLink,
  redeemSignInLink,
  requestAccountDeletion,
  requestSignInLink,
  signInWithGoogle,
  type GoogleAccount,
} from './services/sign-in';
export { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, validatePassword } from './auth/password-policy';
export { generateToken, hashToken } from './auth/tokens';
export {
  findOrCreateFeed,
  mergeDuplicateFeeds,
  retryFeed,
  type MergeResult,
} from './services/feeds';
export {
  DEFAULT_SCHEDULE,
  backoffSeconds,
  decideNextFetch,
  readerActivityFactor,
  updateGapEstimate,
  type FeedScheduleState,
  type FetchOutcome,
  type HealthState,
  type ScheduleConfig,
  type ScheduleDecision,
} from './feeds/schedule';
export { outboxBacklog, recordParseFailure, relayOutbox, type OutboxMessage } from './feeds/outbox';
export {
  ENTRY_EXTRACT_TOPIC,
  findEntriesToResanitize,
  findExtractionsToRedo,
  loadContentSources,
  sanitizeBacklog,
  saveExtraction,
  saveSanitizedEntry,
  type ContentSource,
  type ExtractionRecord,
  type LinkRecord,
  type SanitizedEntry,
  type StaleQuery,
} from './content/content';
export {
  DEFAULT_MAX_REVISIONS,
  ENTRIES_INGESTED_TOPIC,
  contentHash,
  ingestFeedDocument,
  medianPostingGapSeconds,
  type IngestDocument,
  type IngestEnclosure,
  type IngestEntry,
  type IngestOptions,
  type IngestStats,
} from './feeds/ingest';
export {
  FEED_FETCHED_TOPIC,
  claimDueFeeds,
  extendClaim,
  isClaimCurrent,
  recordFetchResult,
  refreshFeedAudience,
  fetchesInLastHour,
  schedulerLagSeconds,
  type ClaimedFeed,
  type FetchReport,
  type RecordResult,
} from './feeds/polling';
export {
  createFolder,
  deleteFolder,
  getOwnedFolder,
  listFolders,
  renameFolder,
} from './services/folders';
export {
  getOwnedSubscription,
  listSubscriptions,
  moveSubscription,
  renameSubscription,
  subscribe,
  unsubscribe,
  type SubscribeInput,
  followedFeedIds,
  getSubscriptionView,
  listSubscriptionViews,
  type SubscriptionView,
} from './services/subscriptions';
export {
  MAX_VIEW_MARK_READ,
  markAllRead,
  keepSaved,
  markViewRead,
  markRead,
  markUnread,
  openEntries,
  setSaved,
  setStarred,
  type ChangeResult,
} from './services/entry-state';
export { countUnread, getEntryStates, type EntryState } from './services/queries';
export { BACKFILL_UNREAD, backfillWatermark } from './services/backfill';
export {
  exploreEntries,
  getEntry,
  MAX_RELEVANT_RESULTS,
  SMART_COUNT_CAP,
  getUnreadCounts,
  listEntries,
  newestEntryId,
  type EntryDetail,
  type EntryListItem,
  type EntryPage,
  type ListOptions,
  type UnreadCounts,
} from './services/timeline';
export {
  MAX_TAGS,
  MAX_TAGS_PER_ENTRY,
  createTag,
  deleteTag,
  listTags,
  renameTag,
  setEntryTags,
} from './services/tags';
export {
  STATS_DAYS,
  TIDY_SNOOZE_DAYS,
  keepFeed,
  readingByFeed,
  rollUpReading,
  tidyReason,
  type FeedReading,
  type TidyReason,
} from './services/hygiene';
export { OLD_SAVED_PER_DAY, scheduleOldSaved } from './services/returning';
export {
  findFeeds,
  findUsers,
  isAdmin,
  platformNumbers,
  updateFeedAsAdmin,
  updateUserAsAdmin,
} from './services/admin';
export { cleanUp, type CleanUpResult, type Retention } from './services/cleanup';
export { exportAccount, type AccountExport } from './services/export';
export { assertViewKey, getMarkers, setMarker } from './services/markers';
export {
  UNDO_MAX_STEPS,
  UNDO_WINDOW_MS,
  describe as describeAction,
  peekUndo,
  undoLast,
  type UndoPreview,
} from './services/undo';
export {
  IMPORT_REQUESTED_TOPIC,
  MAX_IMPORT_REPORT,
  failImport,
  getImport,
  latestImport,
  runImport,
  startImport,
  type ImportProgress,
  type ImportResolver,
  type ImportStatusView,
} from './services/imports';
export {
  DEFAULT_MAX_SMART_FOLDERS,
  createSmartFolder,
  deleteSmartFolder,
  getSmartFolder,
  listSmartFolders,
  smartFolderSearch,
  updateSmartFolder,
  type SmartFolderView,
} from './services/smart-folders';
export {
  getAllUnreadCounts,
  resolveView,
  searchEntries,
  type ResolvedView,
  type SearchOptions,
  type SearchPage,
} from './services/search';
export {
  feedsWritingAbout,
  followMany,
  keepFeedsReady,
  knownFeeds,
  recentImages,
  type Picture,
  type FeedPick,
  type FeedWritingAbout,
  type KnownFeed,
} from './services/catalog';
export {
  ICON_RECHECK_DAYS,
  saveSiteIcon,
  sitesWantingIcons,
  type SiteToCheck,
} from './services/site-icons';
export { COMMON_SHARE, commonWordsIn, resetCommonWords } from './services/common-words';
