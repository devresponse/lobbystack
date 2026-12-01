/**
 * What happens on a live call, and how we steer it, in the platform's own
 * terms whatever the engine.
 *
 * Each adapter turns its engine's events into {@link VoiceEvent}s and carries
 * out {@link VoiceCommand}s in its engine's way. The supervisor's duties read
 * and send only these, so they are the same for every engine.
 *
 * @module
 */

import type { Instant } from '../kernel/time.js';
import type { EndReason, EngineUsage, Party } from '../model/call.js';
import type { CommandId, EventId, TurnId } from '../model/ids.js';
import type { KeypadKey } from '../model/phone.js';

/** What every event the engine sent carries. */
interface EngineEventBase {
  /**
   * The engine's ID for the event. A sideband attached again replays recent
   * events with their IDs unchanged, so the holder skips those already seen.
   */
  readonly id: EventId;
  /** When the engine sent it. */
  readonly at: Instant;
}

/** The call's session has started on the engine. */
export interface CallStarted extends EngineEventBase {
  readonly type: 'started';
}

/**
 * Transcript text for one turn. While `final` is false, `text` is the turn so
 * far; the final event carries the whole turn, and only it is saved.
 */
export interface TranscriptText extends EngineEventBase {
  readonly type: 'transcript';
  readonly party: Party;
  readonly turnId: TurnId;
  readonly text: string;
  readonly final: boolean;
}

/**
 * The caller pressed a key. On GPT-Live, `transport.dtmf.received`; on
 * Realtime, `input_audio_buffer.dtmf_event_received`. Engines whose keypad
 * digits go to the model send none.
 */
export interface KeypadPressed extends EngineEventBase {
  readonly type: 'keypad';
  readonly key: KeypadKey;
}

/**
 * The engine's running count for its bill: GPT-Live's
 * `session.usage.updated`, or Realtime's token counts from `response.done`.
 */
export interface UsageReported extends EngineEventBase {
  readonly type: 'usage';
  readonly usage: EngineUsage;
}

/** The call has ended on the engine: GPT-Live's `session.closed`, or Realtime's close. */
export interface CallEnded extends EngineEventBase {
  readonly type: 'ended';
  readonly reason: EndReason;
}

/** An event the engine sent. */
export type EngineEvent = CallStarted | TranscriptText | KeypadPressed | UsageReported | CallEnded;

/**
 * Who is speaking now, derived by the adapter rather than sent by the engine.
 *
 * On GPT-Live the adapter derives it from the sideband's copy of both
 * directions of the call's audio, with a speech detector, so the audio itself
 * never crosses the seam. It has no event ID and is never skipped as a
 * replay: after a hand-over, detection simply starts again.
 */
export interface SpeechActivity {
  readonly type: 'speech';
  readonly at: Instant;
  readonly party: Party;
  readonly speaking: boolean;
}

/** Anything a sideband delivers. */
export type VoiceEvent = EngineEvent | SpeechActivity;

/**
 * Steering a live call over its sideband. Every command has an ID, which the
 * supervisor records in the call's state before sending, so no command goes
 * out twice, even across a hand-over.
 */
export type VoiceCommand =
  /**
   * Adds to the agent's instructions for the rest of the call, such as the
   * outcome of a keypad PIN. GPT-Live: `session.instructions.append`;
   * Realtime: `session.update` with the instructions extended.
   */
  | { readonly type: 'instruct'; readonly id: CommandId; readonly text: string }
  /**
   * Makes the agent say something now: the greeting if it waits, the time
   * warning, the goodbye. GPT-Live: `session.instructions.append` asking for
   * it at once; Realtime: `response.create` with the text as instructions.
   */
  | { readonly type: 'speak'; readonly id: CommandId; readonly text: string };
