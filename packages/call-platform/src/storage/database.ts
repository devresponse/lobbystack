/**
 * The cell's Postgres, as the call platform's parts see it.
 *
 * Every query about a business runs in a transaction opened as that
 * business, so row security limits it to that business's rows even when the
 * code above it is wrong. The one query that must look across businesses,
 * finding whose a dialled number is, runs as a routing role that can read
 * numbers and nothing else.
 *
 * Only the tables the call path needs appear here; the rest of the schema is
 * out of this package's scope.
 *
 * @module
 */

import type { Result } from '../kernel/result.js';
import type { AbortSignalLike, Instant, Seconds } from '../kernel/time.js';
import type { CallRecord, CallSpan, EndOfCall, TranscriptTurn } from '../model/call.js';
import type { CarrierKind, CredentialRef } from '../model/credential.js';
import type { EngineId, EngineOrder } from '../model/engine.js';
import type {
  BusinessId,
  CallId,
  CarrierNumberId,
  CredentialId,
  EngineCallId,
  JobId,
  ReceptionistId,
  RouteId,
  SipCallId,
} from '../model/ids.js';
import type { CallerNumber, E164 } from '../model/phone.js';
import type { CallJob } from '../jobs/jobs.js';

/** Opens transactions on the cell's database. */
export interface CellDatabase {
  /**
   * Runs `work` in one transaction as the routing role, which may read every
   * business's numbers and nothing else.
   */
  asRouter<T>(work: (tx: RoutingTransaction) => Promise<T>, signal?: AbortSignalLike): Promise<T>;
  /**
   * Runs `work` in one transaction with row security set to one business.
   * Commits if `work` resolves, rolls back if it throws.
   */
  asBusiness<T>(business: BusinessId, work: (tx: BusinessTransaction) => Promise<T>, signal?: AbortSignalLike): Promise<T>;
}

/** What the routing role can see. */
export interface RoutingTransaction {
  readonly numbers: NumberDirectory;
}

/** What one business's transaction can see. */
export interface BusinessTransaction {
  readonly business: BusinessId;
  readonly rules: BusinessRules;
  readonly minutes: MinuteLedger;
  readonly calls: CallRepository;
  readonly transcripts: TranscriptRepository;
  readonly pins: CallerPins;
  readonly outbox: Outbox;
}

/** Whose a number is, and where its calls go. */
export interface NumberAssignment {
  readonly number: E164;
  readonly business: BusinessId;
  /** The receptionist who answers it. */
  readonly receptionist: ReceptionistId;
  readonly engineOrder: EngineOrder;
  readonly carrier: CarrierKind;
  readonly carrierNumberId: CarrierNumberId;
  readonly route: RouteId;
  /**
   * The engine credential its trunk sends calls to. A webhook that came in on
   * another credential doesn't get this number's calls.
   */
  readonly engineCredential: CredentialId;
}

/** The numbers of every business, for the routing role. */
export interface NumberDirectory {
  find(number: E164): Promise<NumberAssignment | null>;
}

/** Whether a business takes calls, from its plan and standing. */
export type BusinessStanding = 'active' | 'suspended' | 'closed';

/** The limits a business's plan sets on its calls. */
export interface CallRules {
  /** How long one call may last. */
  readonly timeLimit: Seconds;
  /** The first stretch of minutes to reserve when a call starts. */
  readonly firstReservation: Seconds;
}

/** A business's rules for calls. */
export interface BusinessRules {
  standing(): Promise<BusinessStanding>;
  /** Whether the caller is on the business's blocked list. */
  isBlocked(caller: CallerNumber): Promise<boolean>;
  callRules(): Promise<CallRules>;
}

/** Minutes held for a call in progress. */
export interface Reservation {
  readonly call: CallId;
  /** How far into the call the reservation covers. */
  readonly through: Seconds;
}

/** The business has too few minutes left. */
export interface OutOfMinutes {
  readonly reason: 'out-of-minutes';
  readonly available: Seconds;
}

/** A business's minutes: reserved as a call goes on, settled when it ends. */
export interface MinuteLedger {
  /** Reserves a call's first stretch. Safe to repeat for the same call. */
  reserve(call: CallId, seconds: Seconds): Promise<Result<Reservation, OutOfMinutes>>;
  /** Extends a call's reservation as its billed time grows. */
  extend(call: CallId, through: Seconds): Promise<Result<Reservation, OutOfMinutes>>;
  /** Charges a finished call's length and frees the rest. Safe to repeat. */
  settle(call: CallId, used: Seconds): Promise<void>;
}

/** A call row's fields when it is first planned. */
export interface NewCall {
  readonly id: CallId;
  readonly receptionist: ReceptionistId;
  readonly engine: EngineId;
  readonly engineCallId: EngineCallId;
  readonly sipCallId?: SipCallId;
  readonly credential: CredentialRef;
  readonly caller: CallerNumber;
  readonly dialled: E164;
  readonly route: RouteId;
  readonly plannedAt: Instant;
}

/** Where a call row stands. */
export type CallStatus =
  /** Planned and waiting for the engine to take our answer. */
  | 'planned'
  /** The engine took it; the call is live. */
  | 'answered'
  /** No engine took it. */
  | 'abandoned'
  /** Ended and recorded. */
  | 'finished';

/** A call row. */
export interface CallRow extends NewCall {
  readonly business: BusinessId;
  readonly status: CallStatus;
  readonly answeredAt?: Instant;
}

/** The business's calls. */
export interface CallRepository {
  /**
   * Writes a planned call. Keyed by the engine's call ID, so the second
   * delivery of the same webhook finds the first's row instead of planning
   * the call again.
   */
  plan(call: NewCall): Promise<{ readonly row: CallRow; readonly created: boolean }>;
  /**
   * Moves a planned call to the other engine of the same vendor, after the
   * first refused it: GPT-Live's call to its Realtime twin.
   */
  retarget(id: CallId, to: { readonly engine: EngineId; readonly engineCallId: EngineCallId }): Promise<CallRow>;
  /** Marks the call live. */
  answered(id: CallId, at: Instant): Promise<void>;
  /** Marks a planned call that no engine took. */
  abandon(id: CallId, reason: string): Promise<void>;
  /** Writes the call's end once; a second end gets the first record back. */
  finish(id: CallId, end: EndOfCall): Promise<{ readonly record: CallRecord; readonly first: boolean }>;
  get(id: CallId): Promise<CallRow | null>;
}

/** The business's transcripts. */
export interface TranscriptRepository {
  /** Saves a finished turn under `(callId, turnId)`. A replayed turn changes nothing. */
  save(turn: TranscriptTurn): Promise<'saved' | 'duplicate'>;
  /** Records a stretch the sideband missed, for the record job to fill from the recording. */
  markGap(call: CallId, span: CallSpan): Promise<void>;
}

/** What checking a keypad PIN found. */
export type PinCheck = 'valid' | 'invalid' | 'no-pin';

/**
 * The business's callers' keypad PINs, stored hashed. Only the call
 * supervisor checks them, with digits it never writes down.
 */
export interface CallerPins {
  /** Checks digits against the PIN of the caller's contact, in constant time. */
  check(caller: CallerNumber, digits: string): Promise<PinCheck>;
}

/** A committed outbox row, waiting to be queued. */
export interface OutboxRow {
  readonly id: JobId;
  readonly job: CallJob;
}

/**
 * The outbox rows of every business, for the worker's dispatcher, which runs
 * as a role that can read and clear the outbox and nothing else.
 */
export interface OutboxSource {
  /** Claims up to `limit` committed rows, oldest first, for this dispatcher. */
  claim(limit: number): Promise<readonly OutboxRow[]>;
  /** Removes rows once they are queued. */
  done(ids: readonly JobId[]): Promise<void>;
}

/**
 * The transactional outbox. A job added here is committed with the rest of
 * the transaction, and the worker's dispatcher queues it after commit, so a
 * call is never finished without its follow-up jobs, nor the reverse.
 */
export interface Outbox {
  /** Adds a job. The ID makes adding the same job twice harmless. */
  add(job: CallJob, id: JobId): Promise<void>;
}
