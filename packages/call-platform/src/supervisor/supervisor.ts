/**
 * The call supervisor: its own service in each cell, holding each live
 * call's sideband under a lease.
 *
 * It listens and steers but answers nothing, since the tools are on the tool
 * server. That one choice is what lets another replica take a call over: a
 * supervisor that answers nothing can take a replayed event safely. A deploy
 * moves each call to a new replica in about a second, and a crash costs a
 * call about 10 to 15 seconds without supervision, while the call itself
 * keeps talking and its tools keep working.
 *
 * @module
 */

import type { AbortSignalLike, Instant, Milliseconds, Seconds } from '../kernel/time.js';
import type { CallRecord } from '../model/call.js';
import type { CallId, ReplicaId } from '../model/ids.js';

/** How a supervision ended. */
export type SupervisionOutcome =
  /** The call ended and was finished. */
  | { readonly kind: 'finished'; readonly record: CallRecord }
  /** Handed over at a drain: state saved, lease released, call offered. */
  | { readonly kind: 'released' }
  /** Another replica took the lease; the sideband was closed without hanging up. */
  | { readonly kind: 'lost-lease'; readonly to: ReplicaId }
  /** The call wasn't taken. */
  | { readonly kind: 'not-taken'; readonly reason: 'held' | 'ended' | 'at-cap' | 'unreachable' };

/**
 * Holds one call. The replica runs one supervision per call it holds.
 */
export interface CallSupervisor {
  /**
   * Holds a call until it ends or this replica lets it go:
   *
   * 1. Takes the call's lease, which raises its epoch, and reads its state.
   * 2. Attaches the sideband, skipping replayed events found in the seen
   *    set, and claims commands an earlier holder never acknowledged.
   * 3. Runs the duties on every event, command, outcome and tick, writing
   *    each decision's patch under the lease before carrying out its
   *    actions, and confirming the epoch before each command to the engine.
   * 4. When the engine reports the end, finishes the call.
   *
   * The replica's loop renews the lease. Aborting the signal releases the
   * call for another replica, as at a drain; when the loop aborts it because
   * a renewal found another holder, the supervision only closes its sideband,
   * without hanging up. A renewal that can't reach Redis keeps the call.
   */
  supervise(call: CallId, signal: AbortSignalLike): Promise<SupervisionOutcome>;
}

/** The supervisor's timings and limits. */
export interface SupervisorSettings {
  /** A lease lapses this long after its last renewal: 10 seconds. */
  readonly leaseTtl: Milliseconds;
  /** How often a holder renews each lease: every 3 seconds. */
  readonly renewEvery: Milliseconds;
  /** How often each replica looks for calls whose lease lapsed: every 5 seconds. */
  readonly sweepEvery: Milliseconds;
  /**
   * The most calls one replica holds: 200 to start, until phase 1's load
   * test sets it. Each sideband brings about 128 KB a second of audio.
   */
  readonly cap: number;
  /** When to nudge the greeting if nobody has spoken: 4 seconds in. */
  readonly greetingAfter: Milliseconds;
  /** How many greeting nudges at most: 3. */
  readonly greetingAttempts: number;
  /** How long a silence ends the call: 75 seconds. */
  readonly silenceTimeout: Milliseconds;
  /** How long before the limit to warn: 60 seconds. */
  readonly warnBefore: Seconds;
  /** How much the engine replays on attach, and so the longest gap with no loss: 3 seconds. */
  readonly replayWindow: Milliseconds;
}

/** One replica's load, for the fleet status address and scaling. */
export interface ReplicaStatus {
  readonly replica: ReplicaId;
  readonly held: number;
  readonly cap: number;
  readonly draining: boolean;
}

/** What a drain did. */
export interface DrainReport {
  /** Calls handed over. */
  readonly released: number;
  /** Calls that ended during the drain. */
  readonly finished: number;
  /** Calls whose state couldn't be saved; their leases will lapse and the sweeper takes them. */
  readonly failed: number;
}

/** One running copy of the supervisor service. */
export interface SupervisorReplica {
  readonly id: ReplicaId;
  /**
   * Runs until the signal aborts: renews every held lease and moves its
   * roster deadline every 3 seconds; takes unheld calls while below its cap;
   * and every 5 seconds offers calls whose lease has lapsed.
   */
  run(signal: AbortSignalLike): Promise<void>;
  /**
   * On SIGTERM: stops taking calls, then for each call it holds saves the
   * state, releases the lease and offers the call. It closes each sideband
   * once the new holder has attached, or first if the engine allows only one
   * sideband at a time, since the replay covers the gap either way.
   */
  drain(deadline: Instant): Promise<DrainReport>;
  status(): ReplicaStatus;
}
