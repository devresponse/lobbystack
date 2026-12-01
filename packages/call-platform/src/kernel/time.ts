/**
 * Time, durations and cancellation.
 *
 * Durations carry their unit in their type, because the design mixes them:
 * a call's limit and billed time are in seconds, leases and timers in
 * milliseconds. Every part reads the time from a {@link Clock} it is given,
 * never from the system, so a test can run a 30-minute call in a millisecond.
 *
 * @module
 */

import type { Brand } from './brand.js';

/** A point in time: milliseconds since the Unix epoch, in UTC. */
export type Instant = Brand<number, 'Instant'>;

/** A length of time in milliseconds. */
export type Milliseconds = Brand<number, 'Milliseconds'>;

/** A length of time in whole seconds, the unit of call limits and billing. */
export type Seconds = Brand<number, 'Seconds'>;

/**
 * The time, and waiting for it. Production uses the system clock; tests use a
 * clock they move by hand.
 */
export interface Clock {
  /** The current time. */
  now(): Instant;
  /**
   * Resolves after `duration`, or rejects with the signal's reason as soon as
   * the signal aborts.
   */
  sleep(duration: Milliseconds, signal?: AbortSignalLike): Promise<void>;
}

/**
 * The part of the web standard `AbortSignal` these interfaces use.
 *
 * Defined here so the package needs neither DOM nor Node types. Every
 * `AbortSignal`, in Node, Bun, Deno or a Cloudflare Worker, satisfies it.
 * Long-running methods take one so a draining service can stop them.
 */
export interface AbortSignalLike {
  /** True once the operation should stop. */
  readonly aborted: boolean;
  /** Why it should stop, once aborted. */
  readonly reason?: unknown;
  /** Calls `listener` once when the signal aborts. */
  addEventListener(type: 'abort', listener: () => void, options?: { readonly once?: boolean }): void;
  /** Stops calling `listener`. */
  removeEventListener(type: 'abort', listener: () => void): void;
}
