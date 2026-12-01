/**
 * The cell's live calls, and the ones waiting for a holder.
 *
 * Every call that needs a supervisor reaches one the same way, whether it is
 * new, released by a draining replica or orphaned by a crashed one: it is
 * offered, and a replica below its cap takes it.
 *
 * @module
 */

import type { Instant } from '../kernel/time.js';
import type { CallId } from '../model/ids.js';

/** `calls:active` and `calls:unheld`, in Redis. */
export interface CallRoster {
  /**
   * Adds a call to `calls:active`, a sorted set by lease deadline, or moves
   * its deadline. The holder calls it on every renewal.
   */
  track(call: CallId, deadline: Instant): Promise<void>;
  /**
   * Calls whose lease deadline has passed: orphans of a replica that died.
   * Every replica's sweeper asks every 5 seconds and offers what it finds.
   */
  overdue(now: Instant, limit: number): Promise<readonly CallId[]>;
  /**
   * Adds a call to `calls:unheld`: a new call from call setup, a call a
   * draining replica released, or an orphan the sweeper found.
   */
  offer(call: CallId): Promise<void>;
  /** Takes up to `limit` unheld calls for this replica to try to lease. */
  take(limit: number): Promise<readonly CallId[]>;
  /** Removes an ended call from both sets. */
  forget(call: CallId): Promise<void>;
}
