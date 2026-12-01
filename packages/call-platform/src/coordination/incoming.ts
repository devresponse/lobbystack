/**
 * Calls while they wait to be answered.
 *
 * OpenAI sends a GPT-Live and a Realtime webhook for the same waiting call,
 * and each webhook reaches the cell twice, through the edge and directly. So
 * call setup remembers waiting calls for a short time, to find a call's twin
 * when GPT-Live refuses it, and records which answer won.
 *
 * @module
 */

import type { Milliseconds } from '../kernel/time.js';
import type { EngineId } from '../model/engine.js';
import type { CallId, SipCallId } from '../model/ids.js';
import type { FailoverStatus, RefusalStatus } from '../model/phone.js';
import type { IncomingCall } from '../voice/provider.js';

/** What became of a waiting call. */
export type IncomingOutcome =
  | { readonly kind: 'answered'; readonly engine: EngineId; readonly call: CallId }
  | { readonly kind: 'refused'; readonly status: RefusalStatus }
  | { readonly kind: 'passed'; readonly status: FailoverStatus };

/** Waiting calls, kept in Redis for a minute or so. */
export interface IncomingCalls {
  /** Keeps a waiting call for `ttl`, so its twin can find it. */
  remember(call: IncomingCall, ttl: Milliseconds): Promise<void>;
  /** The same call offered by another engine of the vendor, if its webhook has arrived. */
  twin(sipCallId: SipCallId, engine: EngineId): Promise<IncomingCall | null>;
  /**
   * Records what became of a call, keyed by its SIP Call-ID, or by the
   * engine's call ID where there is none. The first outcome recorded wins
   * and is returned, so every delivery acts on the same one.
   */
  settle(call: IncomingCall, outcome: IncomingOutcome, ttl: Milliseconds): Promise<IncomingOutcome>;
  /** What became of a call, if anything yet. */
  outcome(call: IncomingCall): Promise<IncomingOutcome | null>;
}
