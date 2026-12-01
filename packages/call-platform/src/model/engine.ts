/**
 * The voice engines, and what each can do.
 *
 * An engine answers the call's SIP itself, so the call's audio never passes
 * through our servers on its way; a GPT-Live sideband only sends us a copy.
 * What differs between engines, and what call setup and the supervisor must
 * plan around, is declared in {@link VoiceCapabilities}.
 *
 * @module
 */

import type { Seconds } from '../kernel/time.js';

/** A voice engine that answers calls over SIP. */
export type EngineId = 'gpt-live' | 'openai-realtime' | 'elevenlabs';

/**
 * The vendor behind an engine. GPT-Live and Realtime share one OpenAI SIP
 * address and one webhook, so the trunk, the directory and the edge deal in
 * vendors, and only call setup tells the two OpenAI engines apart.
 */
export type EngineFamily = 'openai' | 'elevenlabs';

/**
 * The engines a number's calls try, first to last. By default GPT-Live, then
 * Realtime, then ElevenLabs; ElevenLabs first for a business that chose it.
 * The order inside OpenAI is call setup's to apply; the order between vendors
 * is the trunk's.
 */
export type EngineOrder = readonly [EngineId, ...EngineId[]];

/** How the engine reaches the tool server. */
export type ToolTransport = 'mcp' | 'webhook';

/**
 * What an engine can do, declared by its provider so call setup fits each
 * call to its engine before the call starts, never halfway through it.
 *
 * A declaration can drift from the engine. The contract tests, fed with
 * recorded webhooks and sidebands from real calls, check each provider's.
 */
export interface VoiceCapabilities {
  /**
   * Whether a call needs a sideband held by a call supervisor.
   *
   * - `required` (GPT-Live): the sideband is the only source of the
   *   transcript, keypad presses, billed time and the call's end.
   * - `optional` (Realtime): it brings the transcript and speaking first.
   * - `none` (ElevenLabs below Enterprise): there is none.
   */
  readonly sideband: 'required' | 'optional' | 'none';
  /**
   * How the agent comes to speak first.
   *
   * - `on-accept`: the greeting goes in the accept (GPT-Live), nudged over the
   *   sideband if it waits.
   * - `on-command`: only when told to, over the sideband (Realtime).
   * - `first-message`: the engine's own first message (ElevenLabs).
   */
  readonly speaksFirst: 'on-accept' | 'on-command' | 'first-message';
  /**
   * What happens to keypad presses.
   *
   * - `events`: they reach the supervisor, and the model only learns that a
   *   key was pressed, so keypad PINs work.
   * - `to-model`: the digits reach the model, so PIN-protected tools are left
   *   out and the receptionist offers a call back instead.
   */
  readonly keypad: 'events' | 'to-model';
  /**
   * Who carries out hang-up and transfer: our REST calls to the engine, or
   * the engine's own built-in tools.
   */
  readonly callControl: 'our-api' | 'engine-tools';
  /**
   * Where the recording comes from: downloaded from the engine after the
   * call, sent by the engine's webhook, or the carrier trunk's recording.
   */
  readonly recording: 'engine-download' | 'engine-webhook' | 'carrier';
  /** How the engine can reach the tool server, preferred first. */
  readonly toolTransports: readonly [ToolTransport, ...ToolTransport[]];
  /**
   * The engine's limits a plan must fit, such as the size of ElevenLabs'
   * answer to its initiation webhook.
   */
  readonly limits: {
    /** The longest call the engine allows. */
    readonly maxCallLength: Seconds;
    /** The largest answer the engine accepts, in bytes, where it sets one. */
    readonly maxAnswerBytes?: number;
  };
}
