/**
 * JSON values, for data that crosses a process: tool inputs and outputs, job
 * payloads, the call's state in Redis.
 *
 * @module
 */

/** Any value JSON can carry. */
export type JsonValue = null | boolean | number | string | readonly JsonValue[] | JsonObject;

/** A JSON object. */
export interface JsonObject {
  readonly [key: string]: JsonValue;
}

/**
 * A JSON Schema (draft 2020-12) object. MCP's `inputSchema` and ElevenLabs'
 * webhook tool parameters both take one, so a tool describes its input once.
 */
export type JsonSchema = JsonObject;
