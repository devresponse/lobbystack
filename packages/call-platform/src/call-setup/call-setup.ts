/**
 * Call setup: the step between an engine's webhook and our answer, while the
 * caller hears ringing.
 *
 * It runs in each cell's admin service and keeps no state of its own. Every
 * engine's calls go through the same {@link CallPlanner}, so a business's
 * rules live in one place; the engine's provider then sends the plan in its
 * engine's format. The target is an answer within a second of the webhook,
 * so a fallback engine still has time while the call rings.
 *
 * @module
 */

import type { HttpHandler } from '../kernel/http.js';
import type { AbortSignalLike, Instant } from '../kernel/time.js';
import type { VoiceCapabilities } from '../model/engine.js';
import type { AnswerFailure, AnswerPlan, IncomingCall } from '../voice/provider.js';

/** Why a call is refused, and the SIP answer that tells the carrier to stop. */
export type Refusal =
  /** No business on this credential has the dialled number. */
  | { readonly reason: 'unknown-number'; readonly status: 404 }
  /** The business has been closed or suspended. */
  | { readonly reason: 'not-taking-calls'; readonly status: 404 }
  /** The business has no minutes left: the caller hears busy. */
  | { readonly reason: 'out-of-minutes'; readonly status: 486 }
  /** The caller is on the business's blocked list. */
  | { readonly reason: 'blocked-caller'; readonly status: 603 };

/** Why a call is handed to the trunk's next engine with 503. */
export type PassReason =
  /** The engine refused our answer: at its limit or down. */
  | 'engine-refused'
  /** The business's own credential is failing, and calls stop until it is fixed (open decision 8). */
  | 'credential-failing'
  /** The plan couldn't be made or doesn't fit the engine: a bug of ours, alerted. */
  | 'cannot-plan';

/** What to do with a waiting call. */
export type CallPlan =
  | { readonly kind: 'answer'; readonly plan: AnswerPlan }
  | { readonly kind: 'refuse'; readonly refusal: Refusal }
  | { readonly kind: 'pass'; readonly reason: PassReason };

/**
 * The one step that starts every call, the same for every engine:
 *
 * 1. Find the business: the dialled number gives the business and
 *    receptionist, and it must belong to a business on the credential the
 *    webhook came in on.
 * 2. Refuse when the business's rules say so: 404, 486 or 603.
 * 3. Reserve the first stretch of minutes.
 * 4. Fit the call to the engine: on an engine whose keypad digits reach the
 *    model, PIN-protected tools are left out.
 * 5. Build the plan from the agent core's brief, and mint the call token.
 * 6. Write the call row with its engine and credential, and the call's state
 *    in Redis.
 *
 * One database transaction as the business covers the reads and writes, and
 * the call row's key on the engine's call ID makes a second delivery of the
 * same webhook find the first one's plan.
 */
export interface CallPlanner {
  /** Plans a waiting call for its engine. */
  plan(call: IncomingCall, capabilities: VoiceCapabilities, signal?: AbortSignalLike): Promise<CallPlan>;
  /**
   * Moves a planned call to its twin on the other OpenAI engine, after the
   * first refused it: same call ID and reservation, a plan fitted to the new
   * engine, and a new token naming it.
   */
  replan(plan: AnswerPlan, twin: IncomingCall, capabilities: VoiceCapabilities): Promise<CallPlan>;
  /** Marks a planned call answered. */
  answered(plan: AnswerPlan, at: Instant): Promise<void>;
  /** Releases a planned call no engine took: frees its minutes and marks its row. */
  abandon(plan: AnswerPlan, failure: AnswerFailure): Promise<void>;
}

/**
 * Call setup's webhook endpoint, `POST /hooks/<route token>`, which both the
 * call edge and the engine's direct webhook reach. For each webhook it:
 *
 * 1. Resolves the route token to the engine account and its credential, and
 *    checks the signature with the vendor's webhook reader.
 * 2. For an incoming call: remembers it, so its twin can be found; plans it;
 *    and answers, refuses or passes it through the engine's provider.
 * 3. When GPT-Live answers `at-limit` or `unavailable`, replans the call for
 *    its Realtime twin, matched by SIP Call-ID, and answers that instead.
 *    When neither OpenAI engine takes it, passes it on with 503 so the trunk
 *    tries ElevenLabs.
 * 4. Once an engine has taken a call that needs a supervisor, offers it to
 *    the cell's supervisors.
 * 5. For an engine's end-of-call webhook, finishes the call; for a
 *    recording webhook, queues its download.
 *
 * Replies 401 to a bad signature and 200 to anything it has handled, so the
 * engine retries only what never arrived. Every delivery of an event acts on
 * the same recorded outcome; at the engine, the first accept wins.
 */
export interface CallSetup extends HttpHandler {}
