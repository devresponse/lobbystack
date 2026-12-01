/**
 * The lease on a call: which supervisor replica holds the call's sideband.
 *
 * `call:<id>:lease` holds the holder and an epoch. A replica takes it with
 * `SET NX` and a 10-second expiry, and renews it every 3 seconds with a
 * script that first checks it still holds it. Every take-over raises
 * `call:<id>:epoch` by one, and a replica checks the epoch is still its own
 * before each command it sends, so a replica that stalled past its lease
 * can't act on a call another replica now holds.
 *
 * One Redis write per call every 3 seconds is about 330 writes a second at
 * 1,000 calls at once.
 *
 * @module
 */

import type { Brand } from '../kernel/brand.js';
import type { Result } from '../kernel/result.js';
import type { Instant, Milliseconds } from '../kernel/time.js';
import type { CallId, ReplicaId } from '../model/ids.js';

/** A call's take-over count. Each new holder gets a higher one. */
export type Epoch = Brand<number, 'Epoch'>;

/** A replica's hold on a call. */
export interface CallLease {
  readonly call: CallId;
  readonly holder: ReplicaId;
  readonly epoch: Epoch;
  /** When it lapses unless renewed. */
  readonly expiresAt: Instant;
}

/** Why a replica couldn't take a call. */
export type LeaseRefusal =
  /** Another replica holds it. */
  | { readonly reason: 'held'; readonly holder: ReplicaId; readonly expiresAt: Instant }
  /** Redis can't be reached. */
  | { readonly reason: 'unreachable' };

/**
 * Why a lease check or renewal failed.
 *
 * Only `taken` means the lease is lost. While Redis can't be reached no other
 * replica can take the call either, so the holder keeps it and keeps trying.
 */
export type LeaseLoss =
  /** Another replica holds the call now: close the sideband, without hanging up. */
  | { readonly reason: 'taken'; readonly holder: ReplicaId; readonly epoch: Epoch }
  /** Redis can't be reached: keep the call. */
  | { readonly reason: 'unreachable' };

/** Leases on calls, in Redis. */
export interface LeaseStore {
  /** Takes a call's lease if no one holds it, raising its epoch. */
  acquire(call: CallId, holder: ReplicaId, ttl: Milliseconds): Promise<Result<CallLease, LeaseRefusal>>;
  /** Extends a lease the replica still holds, at the same epoch. */
  renew(lease: CallLease, ttl: Milliseconds): Promise<Result<CallLease, LeaseLoss>>;
  /** Gives a lease up, if still held. Safe to repeat. */
  release(lease: CallLease): Promise<void>;
  /**
   * Confirms the lease's epoch is still the call's: the fencing check before
   * every command to the engine.
   */
  confirm(lease: CallLease): Promise<Result<void, LeaseLoss>>;
}
