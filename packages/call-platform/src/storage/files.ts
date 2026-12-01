/**
 * The cell's file storage, on R2 or S3, for call recordings.
 *
 * @module
 */

import type { AbortSignalLike } from '../kernel/time.js';
import type { BusinessId, CallId } from '../model/ids.js';
import type { Recording } from '../model/recording.js';

/** Where a stored recording is. */
export interface StoredRecording {
  /** The object's key, under the business's prefix. */
  readonly key: string;
  readonly bytes: number;
}

/** Stores call recordings. */
export interface RecordingStore {
  /**
   * Streams a call's recording into storage under a key derived from the
   * business and call, so storing it again replaces it rather than adding a
   * copy.
   */
  put(business: BusinessId, call: CallId, recording: Recording, signal?: AbortSignalLike): Promise<StoredRecording>;
  /** Reads a stored recording back, such as to transcribe a gap; `null` if none is stored. */
  open(business: BusinessId, call: CallId, signal?: AbortSignalLike): Promise<Recording | null>;
}
