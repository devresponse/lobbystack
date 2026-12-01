/**
 * Finishing a call, exactly once.
 *
 * Different parts see a call's end on different engines: the supervisor on
 * GPT-Live's `session.closed` or Realtime's close, call setup on ElevenLabs'
 * post-call webhook. Both hand it to the same finisher.
 *
 * @module
 */

import type { CallRecord, EndOfCall } from '../model/call.js';

/** Turns a call's end into its record and its follow-up work. */
export interface CallFinisher {
  /**
   * In one transaction as the business: writes the end to the call row,
   * settles the minutes, saves the transcript when the engine sent it whole,
   * and adds the follow-up jobs to the outbox: store the recording, fill the
   * transcript's gaps, price the call, alert the business. Then revokes the
   * call token and takes the call off the roster.
   *
   * A second end for the same call gets the first record back and changes
   * nothing.
   */
  finish(end: EndOfCall): Promise<CallRecord>;
}
