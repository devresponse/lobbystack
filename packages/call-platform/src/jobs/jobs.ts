/**
 * Durable jobs: the work that follows a call and can wait, retry and run on
 * any worker.
 *
 * Jobs enter through the transactional outbox, in the same transaction as
 * the change that calls for them, and the worker's dispatcher queues them
 * after commit. Each kind has exactly one handler, which the type
 * {@link JobHandlers} enforces.
 *
 * @module
 */

import type { AbortSignalLike, Instant, Milliseconds } from '../kernel/time.js';
import type { CredentialRef } from '../model/credential.js';
import type { EngineId } from '../model/engine.js';
import type { BusinessId, CallId, EngineCallId, JobId, RouteId } from '../model/ids.js';
import type { CallerNumber } from '../model/phone.js';

/**
 * Where to find a call's leg at the carrier: the number's route, whose trunk
 * and carrier account the handler looks up, the caller and the time.
 */
export interface CarrierLeg {
  readonly route: RouteId;
  readonly caller: CallerNumber;
  readonly near: Instant;
}

/** Every job the call platform queues. */
export type CallJob =
  /**
   * Downloads the call's recording from the engine, or from the carrier's
   * trunk when the engine keeps none, into the cell's files.
   */
  | {
      readonly kind: 'store-recording';
      readonly business: BusinessId;
      readonly call: CallId;
      readonly engine: EngineId;
      readonly engineCallId: EngineCallId;
      readonly credential: CredentialRef;
      readonly carrierLeg: CarrierLeg;
    }
  /** Transcribes the stretches the sideband missed from the stored recording. */
  | { readonly kind: 'fill-transcript-gaps'; readonly business: BusinessId; readonly call: CallId }
  /** Looks up the call's leg at the carrier and records its price. */
  | { readonly kind: 'price-call'; readonly business: BusinessId; readonly call: CallId; readonly carrierLeg: CarrierLeg }
  /** Tells the business about the call, by text or email as it chose. */
  | { readonly kind: 'alert-business'; readonly business: BusinessId; readonly call: CallId }
  /** The daily comparison of every route with its trunk. */
  | { readonly kind: 'check-routes' };

/** A job kind's payload. */
export type JobOf<K extends CallJob['kind']> = Extract<CallJob, { readonly kind: K }>;

/** Queues jobs. */
export interface JobQueue {
  /**
   * Adds a job, unless one with the same ID is already waiting or running.
   * Used by the outbox dispatcher, and directly only for work that needs no
   * transaction, such as the daily route check.
   */
  enqueue(job: CallJob, options: { readonly id: JobId; readonly delay?: Milliseconds }): Promise<void>;
}

/** How a job run ended. */
export type JobOutcome =
  | { readonly outcome: 'done' }
  /** Try again later, such as a recording not ready yet. */
  | { readonly outcome: 'retry'; readonly after: Milliseconds; readonly detail?: string }
  /** Give up and alert: retrying won't help. */
  | { readonly outcome: 'failed'; readonly detail: string };

/** Runs one kind of job. Every handler is safe to run twice for the same job. */
export interface JobHandler<K extends CallJob['kind']> {
  readonly kind: K;
  handle(job: JobOf<K>, signal: AbortSignalLike): Promise<JobOutcome>;
}

/** One handler for every kind of job: a missing one fails to compile. */
export type JobHandlers = { readonly [K in CallJob['kind']]: JobHandler<K> };

/** The worker's loop over the queue. */
export interface JobRunner {
  /** Takes and runs jobs until the signal aborts, then lets running jobs finish. */
  run(signal: AbortSignalLike): Promise<void>;
}

/** Moves committed outbox rows into the queue. */
export interface OutboxDispatcher {
  /** Runs until the signal aborts. A row is queued at least once; job IDs make the second time harmless. */
  run(signal: AbortSignalLike): Promise<void>;
}
