/**
 * Telling a business about its calls.
 *
 * @module
 */

import type { AbortSignalLike } from '../kernel/time.js';
import type { BusinessId, CallId } from '../model/ids.js';

/** Sends a business its call alerts, by text or email as it chose. */
export interface BusinessAlerts {
  /**
   * Tells the business about a finished call. Safe to repeat: an alert
   * already sent for the call isn't sent again.
   */
  callFinished(business: BusinessId, call: CallId, signal?: AbortSignalLike): Promise<void>;
}
