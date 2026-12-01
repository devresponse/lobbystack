/**
 * The tool server: the receptionist's tools for every engine.
 *
 * Each cell serves the tools at `/mcp`, over MCP's Streamable HTTP, for
 * GPT-Live and Realtime, and at `/tools/<name>` as plain HTTPS webhooks, for
 * ElevenLabs, which turns MCP off under Zero Retention Mode and HIPAA. It
 * keeps no state: every request carries the call token, so any replica
 * answers any tool call, and replicas deploy and scale freely. A tool that
 * acts on the live call reaches it only through the call's command stream.
 *
 * It is a public endpoint, so it has the checks of any public API: the
 * token, a size limit on bodies and a rate limit per call.
 *
 * @module
 */

import type { HttpHandler } from '../kernel/http.js';
import type { JsonValue } from '../kernel/json.js';
import type { Result } from '../kernel/result.js';
import type { AbortSignalLike, Milliseconds } from '../kernel/time.js';
import type { CallId, ToolName } from '../model/ids.js';
import type { ToolDescriptor, ToolOutcome } from '../model/tool.js';
import type { TokenRejection } from '../credentials/call-tokens.js';

/** The transport-neutral core that both endpoints share. */
export interface ToolInvoker {
  /** The tools a token allows, for MCP's `tools/list`. */
  list(token: string): Promise<Result<readonly ToolDescriptor[], TokenRejection>>;
  /**
   * Runs one tool for one call:
   *
   * 1. Checks the token's signature, expiry, cell and tool list, with no
   *    database read.
   * 2. Checks the call's revocation mark: one Redis read.
   * 3. Takes from the call's rate limit.
   * 4. For a PIN-protected tool, checks the call's PIN mark: one Redis read.
   * 5. Opens a transaction as the token's business and runs the tool, which
   *    the tool's timeout aborts.
   * 6. Records the tool's time and outcome, with the call's IDs and never its
   *    input or output.
   *
   * Always resolves with an outcome the model can read; a failed tool call
   * never ends the call.
   */
  invoke(token: string, tool: ToolName, input: JsonValue, signal?: AbortSignalLike): Promise<ToolOutcome>;
}

/** A call has made too many tool requests too quickly. */
export interface RateLimited {
  readonly reason: 'rate-limited';
  readonly retryAfter: Milliseconds;
}

/** Tool requests allowed per call, in Redis. */
export interface ToolRateLimits {
  /** Takes one request from the call's allowance. */
  take(call: CallId, tool: ToolName): Promise<Result<void, RateLimited>>;
}

/**
 * `/mcp`: MCP's Streamable HTTP transport over the invoker. It answers
 * `initialize`, `tools/list` and `tools/call`, reading the call token from
 * the `Authorization` header. Sessions are not used, so any replica can
 * answer each request.
 */
export interface McpEndpoint extends HttpHandler {}

/**
 * `/tools/<name>`: one HTTPS webhook per tool over the invoker, taking the
 * tool's input as the JSON body and the call token from the `Authorization`
 * header.
 */
export interface WebhookToolEndpoint extends HttpHandler {}

/** The tool server: `/mcp` and `/tools/<name>`, behind a body size limit. */
export interface ToolServer extends HttpHandler {}
