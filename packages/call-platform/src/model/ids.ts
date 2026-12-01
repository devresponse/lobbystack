/**
 * The identifiers the call platform passes around.
 *
 * All are strings at run time. Each has its own brand, so the compiler keeps
 * our call ID apart from the engine's and a business apart from a
 * receptionist. Who mints each one is stated beside it.
 *
 * @module
 */

import type { Brand } from '../kernel/brand.js';

/**
 * A cell: one full stack (services, Postgres, Redis, files) serving a group
 * of businesses. Minted by the directory when the cell is created.
 */
export type CellId = Brand<string, 'CellId'>;

/** A business, the tenant that row security keeps apart. */
export type BusinessId = Brand<string, 'BusinessId'>;

/** One of a business's receptionists. A number is answered by one. */
export type ReceptionistId = Brand<string, 'ReceptionistId'>;

/** Our ID for one call: its call row's key. Minted by call setup. */
export type CallId = Brand<string, 'CallId'>;

/**
 * The engine's ID for a call: GPT-Live's session ID, Realtime's `rtc_` call
 * ID or ElevenLabs' conversation ID. Minted by the engine.
 */
export type EngineCallId = Brand<string, 'EngineCallId'>;

/**
 * The SIP `Call-ID` of the caller's INVITE. OpenAI sends a GPT-Live and a
 * Realtime webhook for the same waiting call; this pairs them.
 */
export type SipCallId = Brand<string, 'SipCallId'>;

/** The carrier's ID for a call leg, such as a Twilio Call SID. */
export type CarrierCallId = Brand<string, 'CarrierCallId'>;

/** A stored provider credential, the cell's or a business's own. */
export type CredentialId = Brand<string, 'CredentialId'>;

/**
 * One running copy of a service. Minted when the process starts and never
 * reused, so a restarted copy can't mistake an old lease for its own.
 */
export type ReplicaId = Brand<string, 'ReplicaId'>;

/**
 * An engine event's ID. A sideband re-attached by another replica replays the
 * last seconds of events with the same IDs, which is how the new holder skips
 * the ones it has already seen.
 */
export type EventId = Brand<string, 'EventId'>;

/**
 * A command's idempotency key. A supervisor duty uses a fixed one, such as
 * `greeting_1`, `limit_warning` or `wrap_up_time`, so a command goes out at
 * most once per call however often the duty runs and whichever replica runs
 * it. A tool uses a new one for each request.
 */
export type CommandId = Brand<string, 'CommandId'>;

/** One turn of the conversation, as the engine numbers it. */
export type TurnId = Brand<string, 'TurnId'>;

/** A tool's stable name, such as `search_knowledge`, the same on every engine. */
export type ToolName = Brand<string, 'ToolName'>;

/**
 * A carrier route: our row for one trunk, shared by every number with the
 * same carrier account, engine account and engine order.
 */
export type RouteId = Brand<string, 'RouteId'>;

/** The carrier's ID for a trunk: a Twilio trunk SID or a Telnyx connection ID. */
export type TrunkId = Brand<string, 'TrunkId'>;

/** The carrier's ID for a number it rents to us. */
export type CarrierNumberId = Brand<string, 'CarrierNumberId'>;

/** The carrier's ID for a text message. */
export type MessageId = Brand<string, 'MessageId'>;

/** The carrier's ID for one verification attempt. */
export type VerificationId = Brand<string, 'VerificationId'>;

/**
 * An unguessable token in an engine webhook's address that names the engine
 * account the webhook belongs to. The call edge maps it to a cell without
 * holding any key, and a cell maps it to a credential.
 */
export type RouteToken = Brand<string, 'RouteToken'>;

/** Names one of a cell's live call-token signing keys: the token's `kid`. */
export type KeyId = Brand<string, 'KeyId'>;

/** A durable job's ID, which is also its idempotency key in the queue. */
export type JobId = Brand<string, 'JobId'>;

/**
 * Mints new IDs. Production uses random, time-ordered IDs (UUIDv7 or ULID);
 * tests use predictable ones.
 */
export interface IdSource {
  /** A new call ID. */
  callId(): CallId;
  /** A new command ID, for a tool's request to the live call. */
  commandId(): CommandId;
  /** A new job ID, for a job with no natural idempotency key. */
  jobId(): JobId;
}
