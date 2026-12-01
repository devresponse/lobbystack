/**
 * The call edge: a small router in front of the cells, on a Cloudflare
 * Worker once there are cells.
 *
 * Engines send webhooks to `https://<edge>/hooks/<route token>`. The edge
 * finds the token's cell in its copy of the directory and forwards the
 * request unchanged, signature and all; the cell checks it. It holds no keys
 * and no call state. OpenAI's second webhook goes straight to the cell, so an
 * edge outage costs OpenAI calls nothing; ElevenLabs' calls depend on it.
 *
 * @module
 */

import type { HttpHandler, RawRequest, RawResponse } from '../kernel/http.js';
import type { AbortSignalLike } from '../kernel/time.js';
import type { CellAddress } from '../directory/directory.js';

/** Sends a request on to a cell. */
export interface CellForwarder {
  /**
   * Forwards a request to the same path at the cell's origin, bytes and
   * headers unchanged, and returns the cell's response, or 502 when the cell
   * can't be reached in time.
   */
  forward(cell: CellAddress, request: RawRequest, signal?: AbortSignalLike): Promise<RawResponse>;
}

/**
 * The edge's handler. Answers 404 to a token it doesn't know, and otherwise
 * passes the cell's response back to the engine.
 */
export interface CallEdge extends HttpHandler {}

/** Keeps the edge's copy of the directory current. */
export interface DirectorySync {
  /** Applies the directory's changes since the copy's cursor. Runs every minute, and on a push from the directory. */
  sync(signal?: AbortSignalLike): Promise<{ readonly applied: number }>;
}
