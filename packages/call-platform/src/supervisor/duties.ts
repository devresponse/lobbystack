/**
 * The supervisor's duties, as pure decisions.
 *
 * Each duty answers one question: given the call's state, what the holder
 * keeps in memory, the time and what just happened, what should change and
 * what should be done? A duty does no I/O, reads no clock and keeps nothing
 * between calls, so it is tested with plain values, and a new holder resumes
 * every duty from the saved state alone.
 *
 * The supervisor around them, the shell, does the I/O. For each trigger it
 * asks every duty, in the order {@link DutyOrder} gives, merges their decisions, writes
 * the merged patch to Redis under the lease, and only then carries out the
 * actions. Writing first makes every action happen at most once: a holder
 * that dies between the write and the action leaves a command marked sent
 * and never sent, which the caller can ask for again, rather than one sent
 * twice.
 *
 * @module
 */

import type { Instant, Seconds } from '../kernel/time.js';
import type { CallSpan, EndOfCall, TranscriptTurn } from '../model/call.js';
import type { VoiceCapabilities } from '../model/engine.js';
import type { CommandId } from '../model/ids.js';
import type { TransferTarget } from '../model/phone.js';
import type { CallScript } from '../agent/agent-core.js';
import type { StatePatch, SupervisedCallState } from '../coordination/call-state.js';
import type { CommandReply, LiveCallCommand } from '../coordination/commands.js';
import type { PinCheck } from '../storage/database.js';
import type { VoiceCommand, VoiceEvent } from '../voice/events.js';

/**
 * What the holder keeps only in memory. Never written to Redis; lost at a
 * hand-over on purpose.
 */
export interface HolderMemory {
  /** The keypad digits typed so far for a PIN. */
  readonly pinDigits: string;
}

/** The result of an action a duty asked for. */
export type ActionOutcome =
  | { readonly action: 'check-pin'; readonly result: PinCheck }
  | { readonly action: 'hang-up' | 'transfer'; readonly request: CommandId | null; readonly ok: boolean }
  | { readonly action: 'extend-minutes'; readonly ok: boolean; readonly through: Seconds };

/** What makes the duties decide. */
export type DutyTrigger =
  /** The sideband is attached. `takeover` when another replica held the call before. */
  | { readonly kind: 'attached'; readonly takeover: boolean }
  /** An event from the sideband, replays already skipped. */
  | { readonly kind: 'event'; readonly event: VoiceEvent }
  /** A tool's command from the call's stream. */
  | { readonly kind: 'command'; readonly command: LiveCallCommand }
  /** An action the duties asked for has finished. */
  | { readonly kind: 'outcome'; readonly outcome: ActionOutcome }
  /** Once a second, for timers. */
  | { readonly kind: 'tick' };

/** Everything a duty decides from. */
export interface DutyInput {
  readonly trigger: DutyTrigger;
  readonly state: SupervisedCallState;
  readonly memory: HolderMemory;
  readonly now: Instant;
  readonly capabilities: VoiceCapabilities;
  /** The words to have the agent say, in the call's language. */
  readonly script: CallScript;
}

/** Something a duty wants done. The shell does it, after writing the patch. */
export type SupervisorAction =
  /** Send a command on the sideband, unless its ID is already in `state.sent`. */
  | { readonly type: 'send'; readonly command: VoiceCommand }
  /** End the call by the engine's API. */
  | { readonly type: 'hang-up'; readonly request: CommandId | null }
  /** Transfer by the engine's API. The patch has already recorded it. */
  | { readonly type: 'transfer'; readonly request: CommandId; readonly target: TransferTarget }
  /** Check the digits typed against the caller's PIN. */
  | { readonly type: 'check-pin'; readonly digits: string }
  /** Set the call's PIN mark, which PIN-protected tools check. */
  | { readonly type: 'mark-pin' }
  /** Save a finished turn of the transcript. */
  | { readonly type: 'save-turn'; readonly turn: TranscriptTurn }
  /** Record a stretch of transcript the sideband missed. */
  | { readonly type: 'mark-gap'; readonly span: CallSpan }
  /** Extend the minutes reservation as billed time grows. */
  | { readonly type: 'extend-minutes'; readonly through: Seconds }
  /** Answer a tool's command. */
  | { readonly type: 'reply'; readonly reply: CommandReply }
  /** Finish the call: its record, its token, its jobs. */
  | { readonly type: 'finish'; readonly end: EndOfCall };

/** One duty's decision. */
export interface DutyDecision {
  /** Changes to the call's state. */
  readonly patch: StatePatch;
  /** Changes to the holder's memory. */
  readonly memory?: Partial<HolderMemory>;
  /** What to do, in order. */
  readonly actions: readonly SupervisorAction[];
}

/** The supervisor's duties. */
export type DutyName =
  /** Nudge the greeting if nobody has spoken 4 seconds in, up to 3 times. */
  | 'greeting'
  /** Track who speaks; check on, then end, a silent call after 75 seconds. */
  | 'speech'
  /** Save each finished turn; mark gaps longer than the replay. */
  | 'transcript'
  /** Collect and check a keypad PIN on request. */
  | 'keypad-pin'
  /** Extend the reservation as billed time grows; warn a minute before the limit; say goodbye and hang up at it. */
  | 'time-limit'
  /** Carry out tools' hang-up and transfer commands once the agent has finished speaking. */
  | 'commands'
  /** Finish the call when the engine reports its end. */
  | 'end';

/** The order the shell asks the duties in and merges their decisions: later patches win, `sent` IDs add up. */
export type DutyOrder = readonly ['greeting', 'speech', 'transcript', 'keypad-pin', 'time-limit', 'commands', 'end'];

/** One duty. */
export interface SupervisorDuty<N extends DutyName = DutyName> {
  readonly name: N;
  /** Pure: the same input always gives the same decision. */
  decide(input: DutyInput): DutyDecision;
}

/** One duty of each name: a missing one fails to compile. */
export type SupervisorDuties = { readonly [N in DutyName]: SupervisorDuty<N> };
