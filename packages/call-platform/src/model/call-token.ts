/**
 * The call token: one call's permission to use its tools.
 *
 * Call setup mints one for each call and gives it to the engine, which sends
 * it with every tool request. It is signed rather than stored, so the tool
 * server trusts it without a lookup. It is narrow and short-lived, rather
 * than a business's API key, because it passes through a provider's systems:
 * a leaked token opens one business's allowed tools on one call, and only
 * until that call ends.
 *
 * @module
 */

import type { Brand } from '../kernel/brand.js';
import type { Instant } from '../kernel/time.js';
import type { EngineId } from './engine.js';
import type { BusinessId, CallId, CellId, KeyId, ReceptionistId, ToolName } from './ids.js';

/**
 * A call token as it travels: a compact JWT signed with HMAC-SHA256 under one
 * of the cell's keys, about 400 bytes.
 *
 * - On GPT-Live and Realtime it goes in the `authorization` field of the MCP
 *   tool in the accept. OpenAI sends it to `/mcp` as the `Authorization`
 *   header and leaves it out of the session data it returns.
 * - On ElevenLabs it goes in the `secret__call_token` dynamic variable, which
 *   reaches only the webhook tools' `Authorization` header, never the model.
 */
export type CallToken = Brand<string, 'CallToken'>;

/** What a call token grants, as its claims. */
export interface CallTokenClaims {
  /** The cell that minted it; a token from another cell is refused. */
  readonly cell: CellId;
  /** The business whose rows the tools may touch, under row security. */
  readonly business: BusinessId;
  /** The receptionist answering the call. */
  readonly receptionist: ReceptionistId;
  /** The call. Revoking it ends the token at once. */
  readonly call: CallId;
  /** The engine the call runs on. */
  readonly engine: EngineId;
  /** The tools this call may use; any other is refused. */
  readonly tools: readonly ToolName[];
  /** When it was minted. */
  readonly issuedAt: Instant;
  /**
   * When it stops working on its own: the call's time limit plus 5 minutes,
   * so a slow last tool call still works.
   */
  readonly expiresAt: Instant;
  /** The key it was signed with, so a key can rotate during a call. */
  readonly keyId: KeyId;
}
