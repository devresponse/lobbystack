/**
 * The voice engine interface.
 *
 * A {@link VoiceProvider} is one engine reached with one credential. Above
 * it, call setup, the supervisor and the record job work in the platform's
 * terms and never learn which engine runs a call; below it, each adapter
 * speaks its engine's API. A provider does three jobs, each its own role so
 * every part depends only on the role it uses:
 *
 * 1. Start a call: our answer or refusal, sent in the engine's format
 *    ({@link CallAnswering}). Reading the engine's webhooks comes first, per
 *    vendor account ({@link EngineWebhooks}).
 * 2. Steer the live call where the engine lets us: hang-up and transfer by
 *    our API ({@link LiveCallControl}), and the sideband
 *    ({@link SidebandConnector}).
 * 3. After the call, hand over what the engine keeps: the recording
 *    ({@link EngineRecords}).
 *
 * Business rules, tools and billing sit above the seam.
 *
 * @module
 */

import type { RawRequest, RawResponse } from '../kernel/http.js';
import type { Result } from '../kernel/result.js';
import type { AbortSignalLike, Instant, Seconds } from '../kernel/time.js';
import type { EndOfCall } from '../model/call.js';
import type { CallToken } from '../model/call-token.js';
import type { CredentialRef } from '../model/credential.js';
import type { EngineId, VoiceCapabilities } from '../model/engine.js';
import type { BusinessId, CallId, EngineCallId, ReceptionistId, SipCallId } from '../model/ids.js';
import type { CallerNumber, E164, FailoverStatus, RefusalStatus, TransferTarget } from '../model/phone.js';
import type { Recording, RecordingFailure } from '../model/recording.js';
import type { ToolDescriptor } from '../model/tool.js';
import type { AttachOptions, VoiceSession } from './session.js';

/** A call waiting to be answered, while the caller hears ringing. */
export interface IncomingCall {
  /** The engine that offers the call. */
  readonly engine: EngineId;
  /** The engine's ID for the call. */
  readonly engineCallId: EngineCallId;
  /**
   * The INVITE's SIP `Call-ID`, which pairs GPT-Live's and Realtime's
   * webhooks for the same call. Absent where the engine doesn't send it.
   */
  readonly sipCallId?: SipCallId;
  /** Who is calling. */
  readonly caller: CallerNumber;
  /**
   * The number the caller dialled: from the `Diversion`,
   * `P-Called-Party-ID` or `To` header on OpenAI, from `called_number` on
   * ElevenLabs.
   */
  readonly dialled: E164;
  /**
   * The engine credential the webhook came in on. The dialled number must
   * belong to a business on this credential, or the call is refused.
   */
  readonly credential: CredentialRef;
  /** When the webhook arrived. */
  readonly receivedAt: Instant;
}

/** Where the engine reaches the tool server. */
export interface ToolServerAddress {
  /** The MCP endpoint, such as `https://cell.example.net/mcp`. */
  readonly mcp: string;
  /** The base of the webhook tools; a tool is at the base plus its name. */
  readonly webhooks: string;
}

/** What the engine is told when it answers a call, in the platform's terms. */
export interface AnswerPlan {
  readonly callId: CallId;
  readonly business: BusinessId;
  readonly receptionist: ReceptionistId;
  /** The receptionist's instructions for this call, already fitted to the engine. */
  readonly instructions: string;
  /** What the agent says first. */
  readonly greeting: string;
  /** The call's language, as a BCP 47 tag such as `en-CA`. */
  readonly language: string;
  /** The engine's own name or ID for the voice. */
  readonly voice: string;
  /** The tools this call may use, already filtered for the engine. */
  readonly tools: readonly ToolDescriptor[];
  /** Where the engine sends tool requests. */
  readonly toolServer: ToolServerAddress;
  /** Sent with every tool request. */
  readonly callToken: CallToken;
  /**
   * The call's time limit. With a sideband, the supervisor warns, says
   * goodbye and hangs up at it; without one, the engine's own maximum call
   * length is set to it.
   */
  readonly timeLimit: Seconds;
}

/** An engine webhook, checked and read. */
export type EngineWebhook =
  /** A call is waiting for our answer. */
  | { readonly kind: 'incoming-call'; readonly call: IncomingCall }
  /** The engine reports a call's end by webhook (ElevenLabs' post-call webhooks). */
  | { readonly kind: 'call-ended'; readonly end: EndOfCall }
  /** The engine has a call's recording ready (ElevenLabs' `post_call_audio`). */
  | { readonly kind: 'recording-ready'; readonly callId: CallId; readonly engineCallId: EngineCallId }
  /** An event the platform doesn't use; answered with 200 and dropped. */
  | { readonly kind: 'ignored'; readonly type: string };

/** Why a webhook was refused. Answered with 400 or 401, and never retried by us. */
export type WebhookRejection =
  /** Neither webhook secret matches the signature. */
  | { readonly reason: 'bad-signature' }
  /** Signed too long ago: outside the replay window. */
  | { readonly reason: 'too-old' }
  /** Signed, but not a body we can read. */
  | { readonly reason: 'malformed'; readonly detail?: string };

/** Reads one vendor account's webhooks. */
export interface EngineWebhooks {
  /**
   * Checks the signature against the credential's webhook secrets, current
   * then previous, and only then reads the body. Nothing in the request is
   * trusted before this returns `ok`.
   */
  read(request: RawRequest): Promise<Result<EngineWebhook, WebhookRejection>>;
}

/** Why the engine didn't take our answer. Call setup's next step depends on which. */
export type AnswerFailure =
  /** The engine's cap on calls at once (GPT-Live's is per OpenAI organization). Try the next engine. */
  | { readonly reason: 'at-limit' }
  /** The engine is down or didn't answer in time. Try the next engine. */
  | { readonly reason: 'unavailable'; readonly detail?: string }
  /**
   * The call is no longer waiting: the caller hung up, or another delivery
   * of the same webhook answered first, which is fine: the first accept wins.
   */
  | { readonly reason: 'gone' }
  /** The plan is bigger than the engine takes. A bug of ours: alert, and pass the call on. */
  | { readonly reason: 'too-large'; readonly bytes: number }
  /** The engine says our request is wrong. A bug of ours: alert, and pass the call on. */
  | { readonly reason: 'bad-request'; readonly detail?: string }
  /** The engine refused the credential. Reported to credential health. */
  | { readonly reason: 'bad-key' };

/** Starts calls: sends our answer in the engine's format. */
export interface CallAnswering {
  /**
   * Answers a call with a plan: GPT-Live's accept with Responses delegation,
   * the MCP tool and the greeting; Realtime's accept with the MCP tool; or
   * ElevenLabs' reply to its initiation webhook, with the overrides and the
   * call token as `secret__call_token`.
   *
   * @returns The reply to put on the engine's webhook request. For OpenAI
   * it is a plain 200, the accept having gone by REST; for ElevenLabs it
   * carries the plan itself.
   */
  answer(call: IncomingCall, plan: AnswerPlan, signal?: AbortSignalLike): Promise<Result<RawResponse, AnswerFailure>>;
  /**
   * Refuses a call with a SIP status. A {@link RefusalStatus} ends it at the
   * carrier; the {@link FailoverStatus} makes the carrier try the trunk's
   * next origination address.
   *
   * @returns The reply to put on the engine's webhook request.
   */
  refuse(call: IncomingCall, status: RefusalStatus | FailoverStatus): Promise<Result<RawResponse, AnswerFailure>>;
}

/** Why a live call couldn't be steered. */
export type ControlFailure =
  | { readonly reason: 'call-ended' }
  | { readonly reason: 'unavailable'; readonly detail?: string }
  | { readonly reason: 'refused'; readonly detail?: string };

/**
 * Hang-up and transfer by our API, on engines that offer it
 * (`capabilities.callControl` is `our-api`). On the others, the agent's own
 * tools do both.
 */
export interface LiveCallControl {
  /** Ends the call. Safe to repeat: hanging up an ended call succeeds. */
  hangUp(engineCallId: EngineCallId): Promise<Result<void, ControlFailure>>;
  /**
   * Transfers the call by SIP REFER, which the carrier carries out. Not safe
   * to repeat at the engine, so the supervisor writes the transfer into the
   * call's state before calling this, and a new holder never sends it again.
   */
  transfer(engineCallId: EngineCallId, target: TransferTarget): Promise<Result<void, ControlFailure>>;
}

/** Why a sideband couldn't be attached. */
export type AttachFailure =
  | { readonly reason: 'call-ended' }
  | { readonly reason: 'unavailable'; readonly detail?: string }
  /** The engine refused, for example a second sideband while one is open. Phase 1 tests whether it does. */
  | { readonly reason: 'refused'; readonly detail?: string };

/** Attaches sidebands, on engines that have one (`capabilities.sideband` isn't `none`). */
export interface SidebandConnector {
  /** Opens a sideband to a live call. */
  attach(engineCallId: EngineCallId, options: AttachOptions): Promise<Result<VoiceSession, AttachFailure>>;
}

/** What the engine keeps after the call. */
export interface EngineRecords {
  /**
   * Downloads the call's recording: GPT-Live's
   * `GET /v1/live/sessions/{id}/content`, or ElevenLabs' conversation audio.
   */
  recording(engineCallId: EngineCallId, signal?: AbortSignalLike): Promise<Result<Recording, RecordingFailure>>;
}

/**
 * One voice engine on one credential.
 *
 * `control` is present exactly when `capabilities.callControl` is `our-api`,
 * and `sideband` exactly when `capabilities.sideband` isn't `none`; the
 * contract tests check both. Code that needs them checks for them, so the
 * compiler makes it handle the engines that have none.
 */
export interface VoiceProvider {
  readonly engine: EngineId;
  /** The engine credential: the cell's account or a business's own. */
  readonly credential: CredentialRef;
  readonly capabilities: VoiceCapabilities;
  readonly answering: CallAnswering;
  readonly control?: LiveCallControl;
  readonly sideband?: SidebandConnector;
  readonly records: EngineRecords;
}
