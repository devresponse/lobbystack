/**
 * The contract between the receptionist's tools and the tool server that
 * hosts them.
 *
 * The agent core defines the tools; the tool server checks each request and
 * runs the tool with a {@link ToolContext} scoped to one call of one
 * business. A tool can touch only that business's rows and only that call.
 *
 * @module
 */

import type { JsonValue } from '../kernel/json.js';
import type { Telemetry } from '../kernel/telemetry.js';
import type { AbortSignalLike, Clock } from '../kernel/time.js';
import type { CallTokenClaims } from '../model/call-token.js';
import type { IdSource, ToolName } from '../model/ids.js';
import type { TransferTarget } from '../model/phone.js';
import type { ToolDescriptor, ToolOutcome } from '../model/tool.js';
import type { CommandReply, NoReply } from '../coordination/commands.js';
import type { BusinessTransaction } from '../storage/database.js';

/** What a tool may ask of the live call. */
export type LiveCallRequest =
  | { readonly type: 'hang-up' }
  | { readonly type: 'transfer'; readonly target: TransferTarget }
  | { readonly type: 'collect-pin' };

/**
 * The live call, as one tool run sees it. Bound to the token's call: a tool
 * can't send a command to any other.
 */
export interface LiveCallHandle {
  /** Asks the call's holder to act, through the call's command stream, and waits briefly for the reply. */
  request(request: LiveCallRequest): Promise<CommandReply | NoReply>;
}

/** Everything one tool run gets. */
export interface ToolContext {
  /** Who is calling the tool: the verified claims of the call token. */
  readonly claims: CallTokenClaims;
  /** A transaction as the token's business, under row security. */
  readonly tx: BusinessTransaction;
  readonly liveCall: LiveCallHandle;
  readonly clock: Clock;
  readonly ids: IdSource;
  readonly telemetry: Telemetry;
  /** Aborts at the tool's timeout, or when the engine gives up on the request. */
  readonly signal: AbortSignalLike;
}

/** One tool, ready to run. */
export interface RegisteredTool {
  readonly descriptor: ToolDescriptor;
  /**
   * Checks `input` against the descriptor's schema, then runs. Resolves with
   * an outcome for every input, `invalid-input` included; throws only on a
   * fault, which the tool server turns into `unavailable`.
   */
  run(input: JsonValue, context: ToolContext): Promise<ToolOutcome>;
}

/** All the receptionist's tools. */
export interface ToolRegistry {
  list(): readonly ToolDescriptor[];
  get(name: ToolName): RegisteredTool | undefined;
}
