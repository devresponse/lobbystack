/**
 * The command stream: how a tool asks for something only the call's holder
 * can do.
 *
 * A tool that acts on the live call, to hang up, transfer or ask for a PIN,
 * adds a command to `call:<id>:commands`, a Redis stream, and waits a few
 * seconds for the reply on `call:<id>:reply:<command id>`. The holder reads
 * the stream as a consumer group, carries the command out and acknowledges
 * it; a new holder claims what was delivered but never acknowledged. It is a
 * stream rather than pub/sub because a message published while no replica
 * holds the call would be lost, while a stream keeps it.
 *
 * @module
 */

import type { AbortSignalLike, Instant, Milliseconds } from '../kernel/time.js';
import type { CallId, CommandId, ReplicaId } from '../model/ids.js';
import type { TransferTarget } from '../model/phone.js';

/** What a tool asks the call's holder to do. */
export type LiveCallCommand = {
  readonly id: CommandId;
  readonly call: CallId;
  readonly issuedAt: Instant;
} & (
  /** End the call, once the agent has finished speaking. Safe to repeat. */
  | { readonly type: 'hang-up' }
  /** Transfer the caller, once the agent has finished speaking. */
  | { readonly type: 'transfer'; readonly target: TransferTarget }
  /**
   * Collect the caller's keypad PIN. Replied to at once; the outcome reaches
   * the model as an instruction, and sets the call's PIN mark.
   */
  | { readonly type: 'collect-pin' }
);

/** The holder's answer to a command. */
export type CommandReply =
  /** Done, or for `collect-pin`, started. */
  | { readonly command: CommandId; readonly outcome: 'done' }
  /** Not done, and won't be: say why to the caller. */
  | { readonly command: CommandId; readonly outcome: 'refused'; readonly reason: 'call-ending' | 'not-supported' | 'locked' }
  /** It failed at the engine. */
  | { readonly command: CommandId; readonly outcome: 'failed'; readonly detail?: string };

/** No reply came in time: no replica holds the call right now, or it is slow. The command stays queued. */
export interface NoReply {
  readonly command: CommandId;
  readonly outcome: 'no-reply';
}

/** The sending side, for tools. */
export interface LiveCallCommands {
  /** Adds a command to the call's stream and waits up to `wait` for the reply. */
  send(command: LiveCallCommand, wait: Milliseconds, signal?: AbortSignalLike): Promise<CommandReply | NoReply>;
}

/** A command as one consumer received it. */
export interface DeliveredCommand {
  /** The stream entry's ID, for acknowledging it. */
  readonly entry: string;
  readonly command: LiveCallCommand;
  /** How many times it has been delivered; more than one after a hand-over. */
  readonly deliveries: number;
}

/** The receiving side, for the call's holder. */
export interface CommandInbox {
  /** Waits up to `block` for new commands on a call's stream. */
  next(call: CallId, consumer: ReplicaId, block: Milliseconds, signal?: AbortSignalLike): Promise<readonly DeliveredCommand[]>;
  /** Claims commands delivered to an earlier holder and never acknowledged (`XAUTOCLAIM`). */
  claimStale(call: CallId, consumer: ReplicaId, idleFor: Milliseconds): Promise<readonly DeliveredCommand[]>;
  /** Publishes the reply and acknowledges the command. */
  complete(call: CallId, delivery: DeliveredCommand, reply: CommandReply): Promise<void>;
}
