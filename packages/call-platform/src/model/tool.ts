/**
 * The receptionist's tools as engines see them: what each is called, what it
 * takes, and what comes back.
 *
 * @module
 */

import type { JsonSchema, JsonValue } from '../kernel/json.js';
import type { Milliseconds } from '../kernel/time.js';
import type { ToolName } from './ids.js';

/**
 * A tool's public description. The same description serves MCP's
 * `tools/list` and an ElevenLabs webhook tool, so each tool is described once.
 */
export interface ToolDescriptor {
  /** The tool's name, the same on every engine. */
  readonly name: ToolName;
  /** What the tool does and when to use it, written for the model. */
  readonly description: string;
  /** The input it takes, as JSON Schema. */
  readonly inputSchema: JsonSchema;
  /**
   * True if the tool runs only after the caller entered the business's keypad
   * PIN on this call. Left out of calls on engines whose keypad digits reach
   * the model.
   */
  readonly pinProtected: boolean;
  /**
   * True if the tool acts on the live call (hang up, transfer, ask for a
   * PIN). It does so through the call's command stream, never by calling the
   * engine itself.
   */
  readonly actsOnCall: boolean;
  /** How long the tool may take before the tool server stops it. */
  readonly timeout: Milliseconds;
}

/**
 * Why a tool call failed. The receptionist hears a sentence it can say; the
 * code is for metrics and logs.
 */
export type ToolErrorCode =
  /** The input didn't match the tool's schema. */
  | 'invalid-input'
  /** The token doesn't allow this tool, or the token is bad, expired or revoked. */
  | 'not-allowed'
  /** A PIN-protected tool, and the caller hasn't entered the PIN on this call. */
  | 'pin-required'
  /** The call has ended. */
  | 'call-ended'
  /** Something the tool needs can't be reached; the call goes on. */
  | 'unavailable'
  /** The tool ran past its timeout. */
  | 'timed-out';

/**
 * What a tool call returns to the engine.
 *
 * `text` is what the model reads, in the call's language, and is never empty:
 * on a failure it lets the receptionist say it can't check that now, and the
 * call goes on.
 */
export type ToolOutcome =
  | { readonly ok: true; readonly text: string; readonly data?: JsonValue }
  | { readonly ok: false; readonly error: ToolErrorCode; readonly text: string };
