import type { Clock, IdGenerator } from '@colophon/contracts';
import type { Database } from '@colophon/db';

/** Everything a core service needs, injected by the app's composition root (or a test). */
export interface CoreContext {
  db: Database;
  clock: Clock;
  ids: IdGenerator;
  /** Per-user quotas from @colophon/config. Omitted limits are not enforced (tests). */
  limits?: CoreLimits;
  /**
   * Record user events into this group instead of a new one per action. Set only by work
   * that should undo as one step, such as an OPML import (whose job id is the group).
   */
  eventGroupId?: string;
}

export interface CoreLimits {
  /** The usual limit; `users.max_subscriptions` replaces it for one person. */
  maxSubscriptions?: number;
  /** Smart folders per user (QUOTA_MAX_SMART_FOLDERS); defaults to 50. */
  maxSmartFolders?: number;
  /** Accounts the server takes on (MAX_ACCOUNTS); sign-ups stop there. */
  maxAccounts?: number;
}
