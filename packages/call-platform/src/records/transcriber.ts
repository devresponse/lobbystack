/**
 * Transcribing stretches of a recording, to fill the gaps a sideband missed.
 *
 * The engine replays about 3 seconds when a sideband is attached again. A
 * longer gap is marked in the transcript, and after the call the record job
 * transcribes that stretch of the recording and fills it in.
 *
 * @module
 */

import type { AbortSignalLike } from '../kernel/time.js';
import type { CallSpan, TranscriptTurn } from '../model/call.js';
import type { CallId } from '../model/ids.js';
import type { Recording } from '../model/recording.js';

/** Turns stretches of a recording into transcript turns. */
export interface Transcriber {
  /**
   * Transcribes the given stretches. The turns it returns are marked
   * `recording` and keyed so filling the same gap twice saves them once.
   */
  transcribe(
    call: CallId,
    recording: Recording,
    spans: readonly CallSpan[],
    language: string,
    signal?: AbortSignalLike,
  ): Promise<readonly TranscriptTurn[]>;
}
