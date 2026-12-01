/**
 * The sideband: one connection to a live call's session.
 *
 * Every GPT-Live call keeps one, because GPT-Live sends the transcript,
 * keypad presses, billed time and the call's end over nothing else. A call
 * supervisor holds it under a lease. It listens and steers but answers
 * nothing, since the tools are on the tool server, which is what lets another
 * replica attach in its place and carry on.
 *
 * @module
 */

import type { Result } from '../kernel/result.js';
import type { AbortSignalLike } from '../kernel/time.js';
import type { Party } from '../model/call.js';
import type { EngineCallId } from '../model/ids.js';
import type { VoiceCommand, VoiceEvent } from './events.js';

/** How to attach a sideband. */
export interface AttachOptions {
  /**
   * Ask the engine for its closing handshake at the end of the call
   * (OpenAI's `graceful_close`), so the last events arrive before the
   * connection closes. Phase 1 measures what it adds.
   */
  readonly gracefulClose: boolean;
  /** Aborting it detaches. */
  readonly signal?: AbortSignalLike;
}

/** Why a command couldn't be sent. */
export type SessionFailure =
  /** The connection has closed, by us or the engine. */
  | { readonly reason: 'closed' }
  /** The engine refused the command. */
  | { readonly reason: 'refused'; readonly detail?: string };

/** One attached sideband. */
export interface VoiceSession {
  /** The call this sideband is attached to. */
  readonly engineCallId: EngineCallId;
  /**
   * The call's events. The stream starts with what the engine replays on
   * attach, about the last 3 seconds on OpenAI, and ends when the call ends,
   * the session is detached or the signal aborts. A dropped connection is
   * reconnected inside the adapter, a few times, before the stream fails.
   *
   * Iterate it once: it is a single stream, not a broadcast.
   */
  events(signal?: AbortSignalLike): AsyncIterable<VoiceEvent>;
  /**
   * Sends a command. Resolves once the engine has taken it, not once the
   * agent has acted on it.
   */
  send(command: VoiceCommand): Promise<Result<void, SessionFailure>>;
  /**
   * Closes this connection without ending the call, so another replica can
   * attach. Safe to repeat.
   */
  detach(): Promise<void>;
}

/**
 * Tells speech from silence in a call's audio. A provider whose engine sends
 * audio rather than speech events gets one per session, and turns its
 * changes into `speech` events.
 */
export interface SpeechDetector {
  /**
   * Feeds one chunk of 16-bit little-endian mono PCM for one party.
   *
   * @returns `true` when that party starts speaking, `false` when they stop,
   * `null` when nothing changed.
   */
  push(party: Party, pcm: Uint8Array, sampleRate: number): boolean | null;
}

/** Makes a fresh speech detector for each session. */
export type SpeechDetectorFactory = () => SpeechDetector;
