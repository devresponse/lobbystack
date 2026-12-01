/**
 * HTTP as the platform's parts see it: raw requests in, raw responses out.
 *
 * Every entry point of the call platform is an HTTPS request from someone
 * else's system: an engine's webhook, a carrier's webhook, an engine calling a
 * tool. These types keep the bytes exactly as they arrived, because webhook
 * signatures are computed over them, and keep the parts free of any web
 * framework. A thin adapter turns a Node, Bun or Cloudflare Workers request
 * into a {@link RawRequest} and a {@link RawResponse} back into the
 * runtime's own.
 *
 * @module
 */

import type { AbortSignalLike, Instant } from './time.js';

/**
 * An HTTP request as received, body unparsed.
 *
 * Nothing may parse, trim or re-encode `body` before the request's signature
 * has been checked. The adapter that builds it refuses bodies over a size
 * limit first, so a part never holds an unbounded body in memory.
 */
export interface RawRequest {
  /** The method, upper case, such as `POST`. */
  readonly method: string;
  /**
   * The full URL as the sender addressed it, scheme and query included.
   * Twilio signs the URL, so behind a proxy the adapter must rebuild the
   * public one, not the internal one.
   */
  readonly url: string;
  /** Header names in lower case; repeated headers joined with `, `. */
  readonly headers: ReadonlyMap<string, string>;
  /** The body's exact bytes. */
  readonly body: Uint8Array;
  /** When the request arrived, for replay windows and timing. */
  readonly receivedAt: Instant;
}

/** An HTTP response to send back. */
export interface RawResponse {
  /** The status code. */
  readonly status: number;
  /** Header names in lower case. */
  readonly headers: ReadonlyMap<string, string>;
  /**
   * The body: bytes, or a stream of chunks for a streamed response such as an
   * MCP server-sent event stream. Absent for an empty body.
   */
  readonly body?: Uint8Array | AsyncIterable<Uint8Array>;
}

/**
 * Anything that answers HTTP requests: the call edge, call setup's webhook
 * endpoint and the tool server. Each runtime mounts it with a thin adapter.
 */
export interface HttpHandler {
  /**
   * Answers one request. Resolves with a response for every request it can
   * read, errors included; rejects only on a fault, which the adapter turns
   * into a 500 without details.
   */
  handle(request: RawRequest, signal?: AbortSignalLike): Promise<RawResponse>;
}
