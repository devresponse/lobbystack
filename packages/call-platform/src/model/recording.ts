/**
 * Call recordings, wherever they come from: the engine after the call, the
 * engine's webhook, or the carrier's trunk.
 *
 * @module
 */

/** A call's recording, as a stream of bytes. */
export interface Recording {
  /** Its media type, such as `audio/wav`. */
  readonly contentType: string;
  readonly bytes: AsyncIterable<Uint8Array>;
}

/** Why there is no recording to download. */
export type RecordingFailure =
  /** Not ready yet: retry later. */
  | { readonly reason: 'not-ready' }
  /** None is kept for this call here; another source may have one. */
  | { readonly reason: 'none' }
  | { readonly reason: 'unavailable'; readonly detail?: string };
