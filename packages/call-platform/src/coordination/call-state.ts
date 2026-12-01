/**
 * A supervised call's state, in Redis, never only in a replica's memory.
 *
 * The holder writes it on every change, so a new holder carries on where the
 * old one stopped. Writes are fenced: a write with a lease whose epoch is no
 * longer the call's is refused.
 *
 * @module
 */

import type { Result } from '../kernel/result.js';
import type { Instant, Milliseconds, Seconds } from '../kernel/time.js';
import type { CallSpan, EndReason } from '../model/call.js';
import type { CredentialRef } from '../model/credential.js';
import type { EngineId } from '../model/engine.js';
import type { BusinessId, CallId, CommandId, EngineCallId, EventId, ReceptionistId } from '../model/ids.js';
import type { TransferTarget } from '../model/phone.js';
import type { CallLease, LeaseLoss } from './lease.js';

/**
 * Where a keypad PIN stands. The digits themselves are never written here:
 * they stay in the holder's memory while the caller types, and a new holder
 * asks for the PIN again.
 */
export type PinState =
  | { readonly stage: 'idle' }
  | { readonly stage: 'collecting'; readonly request: CommandId; readonly since: Instant; readonly attempts: number }
  | { readonly stage: 'verified'; readonly at: Instant }
  /** Too many wrong attempts on this call. */
  | { readonly stage: 'locked'; readonly at: Instant };

/**
 * A transfer, written before it is sent so a new holder never sends it
 * twice. If the old holder died between writing and sending, the caller asks
 * again.
 */
export interface PendingTransfer {
  readonly request: CommandId;
  readonly target: TransferTarget;
  readonly requestedAt: Instant;
  readonly sent: boolean;
}

/** `call:<id>:state`: everything a new holder needs to carry on. */
export interface SupervisedCallState {
  readonly call: CallId;
  readonly business: BusinessId;
  readonly receptionist: ReceptionistId;
  readonly engine: EngineId;
  readonly engineCallId: EngineCallId;
  readonly credential: CredentialRef;
  /** The call's language, for the words the supervisor has the agent say. */
  readonly language: string;
  /** When the engine's session started, the zero of the call's clock. */
  readonly startedAt: Instant;
  readonly timeLimit: Seconds;
  /** How far into the call the minutes reservation covers. */
  readonly reservedThrough: Seconds;
  /** The engine's latest billed time, or the time since the start on engines that bill otherwise. */
  readonly billed: Seconds;
  /**
   * The IDs of the commands already sent, such as `greeting_1`,
   * `limit_warning` and `wrap_up_time`. A command whose ID is here is never
   * sent again.
   */
  readonly sent: readonly CommandId[];
  /** Whether anyone has spoken yet, for the greeting nudge. */
  readonly someoneSpoke: boolean;
  /** When someone last spoke, for the silence timeout. */
  readonly lastSpeechAt: Instant | null;
  readonly pin: PinState;
  readonly transfer: PendingTransfer | null;
  /** The last engine event handled. */
  readonly lastEvent: { readonly id: EventId; readonly at: Instant } | null;
  /** Stretches the transcript is missing, from a gap longer than the replay. */
  readonly gaps: readonly CallSpan[];
  /** Set once the call is ending, after the goodbye or a hang-up request. */
  readonly ending: EndReason | null;
}

/** Fields only call setup writes: who the call is and where it runs. */
export type FixedStateField =
  | 'call'
  | 'business'
  | 'receptionist'
  | 'engine'
  | 'engineCallId'
  | 'credential'
  | 'language'
  | 'startedAt'
  | 'timeLimit';

/**
 * A change to a call's state. Fields given replace the stored ones, except
 * `sent`, whose IDs are added to the stored set.
 */
export type StatePatch = Partial<Omit<SupervisedCallState, FixedStateField>>;

/** Supervised calls' state. */
export interface CallStateStore {
  /** Writes a planned call's first state. Call setup calls it. */
  create(state: SupervisedCallState): Promise<void>;
  /** Moves a planned call to another engine of the same vendor, before it is answered. */
  retarget(call: CallId, engine: EngineId, engineCallId: EngineCallId): Promise<void>;
  read(call: CallId): Promise<SupervisedCallState | null>;
  /** Applies a patch if the lease is still the call's current one. */
  update(lease: CallLease, patch: StatePatch): Promise<Result<SupervisedCallState, LeaseLoss>>;
  /** Drops an ended call's state after a grace period. */
  expire(call: CallId, after: Milliseconds): Promise<void>;
}

/**
 * `call:<id>:seen`: the IDs of events handled in the last minute. A new
 * holder checks it only for the events replayed when it attaches; after
 * that, its own memory is enough.
 */
export interface SeenEvents {
  add(call: CallId, ids: readonly EventId[]): Promise<void>;
  /** The subset of `ids` not seen yet, in their order. */
  unseen(call: CallId, ids: readonly EventId[]): Promise<readonly EventId[]>;
}

/**
 * The PIN mark: the tool server's only view of a call's state. A
 * PIN-protected tool runs only while it is set.
 */
export interface PinMarks {
  /** Sets the mark, fenced by the holder's lease. */
  mark(lease: CallLease): Promise<Result<void, LeaseLoss>>;
  /** One Redis read. */
  isVerified(call: CallId): Promise<boolean>;
}
