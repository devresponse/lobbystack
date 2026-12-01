/**
 * A call's conversation, usage and end, in the platform's own terms whatever
 * the engine.
 *
 * @module
 */

import type { Money } from '../kernel/money.js';
import type { Instant, Milliseconds, Seconds } from '../kernel/time.js';
import type { CredentialRef } from './credential.js';
import type { EngineId } from './engine.js';
import type { BusinessId, CallId, EngineCallId, ReceptionistId, TurnId } from './ids.js';
import type { CallerNumber, E164 } from './phone.js';

/** Who spoke: the caller or the receptionist. */
export type Party = 'caller' | 'agent';

/** Why a call ended. */
export type EndReason =
  | 'caller-hung-up'
  | 'agent-hung-up'
  | 'transferred'
  /** The receptionist said goodbye at the call's time limit. */
  | 'time-limit'
  /** No one spoke for the silence timeout, 75 seconds. */
  | 'silence'
  /** The business ran out of minutes during the call. */
  | 'out-of-minutes'
  | 'engine-error'
  | 'unknown';

/**
 * What the engine counts for its bill, which differs by engine. The business
 * is billed by the call's length either way; this is for our own costs.
 */
export type EngineUsage =
  /** GPT-Live: billed seconds, from `session.usage.updated` and `session.closed`. */
  | { readonly unit: 'seconds'; readonly billed: Seconds }
  /** Realtime: token counts, from each `response.done`. */
  | { readonly unit: 'tokens'; readonly input: number; readonly cachedInput: number; readonly output: number }
  /** ElevenLabs: the cost its post-call webhook reports. */
  | { readonly unit: 'cost'; readonly cost: Money };

/** A stretch of the call, from its start. */
export interface CallSpan {
  readonly from: Milliseconds;
  readonly to: Milliseconds;
}

/**
 * One finished turn of the transcript. Saved under the unique key
 * `(callId, turnId)`, so an event replayed after a hand-over can't save it
 * twice.
 */
export interface TranscriptTurn {
  readonly callId: CallId;
  readonly turnId: TurnId;
  readonly party: Party;
  readonly text: string;
  /** When the turn started, from the start of the call. */
  readonly offset: Milliseconds;
  /**
   * `live` when saved during the call; `recording` when transcribed from the
   * recording afterwards to fill a gap the sideband missed.
   */
  readonly source: 'live' | 'recording';
}

/**
 * The end of a call, from whichever part saw it: the supervisor on GPT-Live's
 * `session.closed` or Realtime's close, or call setup on ElevenLabs' post-call
 * webhook.
 */
export interface EndOfCall {
  readonly callId: CallId;
  /**
   * The business, so the end can be written under its row security. On
   * ElevenLabs it comes back in the signed post-call webhook, from the
   * dynamic variables call setup set.
   */
  readonly business: BusinessId;
  readonly engine: EngineId;
  readonly engineCallId: EngineCallId;
  readonly endedAt: Instant;
  readonly reason: EndReason;
  /** The call's length, which the business is billed by. */
  readonly length: Seconds;
  /** The engine's own count, for our costs. */
  readonly engineUsage: EngineUsage;
  /**
   * The whole transcript, when the engine sends it at the end (ElevenLabs).
   * On engines with a sideband the turns were saved during the call.
   */
  readonly transcript?: readonly TranscriptTurn[];
  /** Stretches the transcript is missing, to fill from the recording. */
  readonly transcriptGaps: readonly CallSpan[];
}

/** A finished call, as the call row keeps it. */
export interface CallRecord {
  readonly callId: CallId;
  readonly businessId: BusinessId;
  readonly receptionistId: ReceptionistId;
  readonly engine: EngineId;
  readonly engineCallId: EngineCallId;
  /** The engine credential the call ran on, the cell's or the business's own. */
  readonly credential: CredentialRef;
  readonly caller: CallerNumber;
  readonly dialled: E164;
  readonly startedAt: Instant;
  readonly endedAt: Instant;
  readonly length: Seconds;
  readonly reason: EndReason;
  readonly engineUsage: EngineUsage;
  readonly transcriptGaps: readonly CallSpan[];
}
