/**
 * The telephony interface: one carrier account.
 *
 * The carrier does four jobs: it rents the numbers, carries each call to the
 * engine over a trunk, carries out the engines' transfers, and sends texts
 * and verification codes. Only the trunk is on a call's path, and it is
 * configuration rather than code: once a number points at the right trunk,
 * the carrier and the engine do the rest, even while our servers are down.
 * So nothing here runs during a call. The interface covers numbers, trunks,
 * texts, codes and the carrier's webhooks, each a role of its own.
 *
 * Twilio is the first adapter, Telnyx the second.
 *
 * @module
 */

import type { RawRequest } from '../kernel/http.js';
import type { Money } from '../kernel/money.js';
import type { Result } from '../kernel/result.js';
import type { AbortSignalLike, Instant } from '../kernel/time.js';
import type { CarrierKind, CredentialRef } from '../model/credential.js';
import type { CarrierCallId, CarrierNumberId, MessageId, VerificationId } from '../model/ids.js';
import type { CallerNumber, E164 } from '../model/phone.js';
import type { Recording, RecordingFailure } from '../model/recording.js';
import type { EngineRoute, RouteRef, TrunkState } from './routes.js';

/** What to search for when picking a number. */
export interface NumberQuery {
  /** ISO 3166-1 alpha-2, such as `CA`. */
  readonly country: string;
  readonly areaCode?: string;
  /** Digits the number should contain. */
  readonly contains?: string;
  /** The number must take calls; set `texts` if it must take texts too. */
  readonly texts: boolean;
  readonly limit: number;
}

/** A number the carrier can rent us. */
export interface AvailableNumber {
  readonly number: E164;
  /** A town or region to show beside it. */
  readonly locality?: string;
  readonly texts: boolean;
  readonly monthlyPrice?: Money;
}

/** A number we rent. */
export interface OwnedNumber {
  readonly id: CarrierNumberId;
  readonly number: E164;
  /** A label in the carrier's console. Never a business's name or anything personal. */
  readonly label: string;
  /** The trunk its calls go to, if any. */
  readonly route: RouteRef | null;
}

/** Why a number couldn't be bought. */
export type NumberFailure =
  /** Someone else took it first. */
  | { readonly reason: 'taken' }
  /** The country needs paperwork first, such as an address or a regulatory bundle. */
  | { readonly reason: 'needs-registration'; readonly detail?: string }
  | { readonly reason: 'refused'; readonly detail?: string };

/** Why a price isn't known. */
export type PriceFailure =
  /** The carrier hasn't priced it yet: retry later. */
  | { readonly reason: 'pending' }
  | { readonly reason: 'not-found' };

/** Renting numbers and pointing them at trunks. */
export interface CarrierNumbers {
  search(query: NumberQuery): Promise<readonly AvailableNumber[]>;
  /** Buys a number and points it at a trunk, and its texts at our webhook. */
  buy(input: {
    readonly number: E164;
    readonly label: string;
    readonly route: RouteRef;
    readonly textsUrl: string;
  }): Promise<Result<OwnedNumber, NumberFailure>>;
  /** One of our numbers, by its digits. */
  find(number: E164): Promise<OwnedNumber | null>;
  /** Gives a number back, with any emergency-address steps the carrier needs first. */
  release(id: CarrierNumberId): Promise<void>;
  /** Points a number's calls at a trunk. Safe to repeat. */
  assign(id: CarrierNumberId, route: RouteRef): Promise<void>;
}

/** Trunks, and looking up the calls that crossed them. */
export interface CarrierTrunks {
  /**
   * Creates the trunk for a route, or corrects the one there: its origination
   * addresses, priorities and weights, TLS and SRTP, and transfers allowed.
   * Safe to repeat. Needs a key that may change trunks, a powerful key to
   * protect.
   */
  ensureRoute(route: EngineRoute, existing: RouteRef | null): Promise<RouteRef>;
  /** What the carrier has for a trunk now, or `null` if it is gone. */
  inspect(ref: RouteRef): Promise<TrunkState | null>;
  /** Finds the carrier's leg of a call, by trunk, caller and time, for its price. */
  findCall(input: {
    readonly route: RouteRef;
    readonly caller: CallerNumber;
    readonly near: Instant;
  }): Promise<CarrierCallId | null>;
  /** What the carrier charged for a call leg. */
  callPrice(id: CarrierCallId): Promise<Result<Money, PriceFailure>>;
  /**
   * The trunk's recording of a call, for engines that keep none (Realtime).
   * `none` when the trunk doesn't record.
   */
  recording(id: CarrierCallId, signal?: AbortSignalLike): Promise<Result<Recording, RecordingFailure>>;
}

/** Why a text wasn't sent. */
export type TextFailure =
  /** The number has no approved registration for texts (US A2P 10DLC or toll-free verification). */
  | { readonly reason: 'not-registered' }
  /** The recipient opted out. */
  | { readonly reason: 'opted-out' }
  | { readonly reason: 'refused'; readonly detail?: string };

/**
 * Texts. A text goes out from the carrier that holds the sending number, and
 * text registrations are per carrier.
 */
export interface CarrierTexts {
  send(input: {
    readonly from: E164;
    readonly to: E164;
    readonly body: string;
    /** Where the carrier reports delivery. */
    readonly statusUrl?: string;
  }): Promise<Result<{ readonly id: MessageId }, TextFailure>>;
  /** What the carrier charged for a text. */
  price(id: MessageId): Promise<Result<Money, PriceFailure>>;
}

/** Why a verification failed to start or check. */
export type VerificationFailure =
  | { readonly reason: 'too-many-attempts' }
  | { readonly reason: 'expired' }
  | { readonly reason: 'refused'; readonly detail?: string };

/**
 * Verification codes, which don't depend on a business's numbers: Twilio
 * Verify first, Telnyx's service as a second.
 */
export interface PhoneVerification {
  /** Sends a code. */
  start(to: E164): Promise<Result<{ readonly id: VerificationId }, VerificationFailure>>;
  /** Checks a code; `false` for a wrong one. */
  check(to: E164, code: string): Promise<Result<boolean, VerificationFailure>>;
}

/** The carrier's own webhooks: texts in, and delivery reports. */
export interface CarrierWebhooks {
  /**
   * Checks a webhook's signature: Twilio's `X-Twilio-Signature`, HMAC-SHA1
   * over the URL and sorted parameters keyed with the auth token; Telnyx's
   * `telnyx-signature-ed25519` over the timestamp and raw body. Either of the
   * credential's two secrets passes.
   */
  verify(request: RawRequest): Promise<boolean>;
}

/** One carrier account: the cell's account or subaccount, or a business's own. */
export interface CarrierAdapter {
  readonly carrier: CarrierKind;
  readonly credential: CredentialRef<CarrierKind>;
  readonly numbers: CarrierNumbers;
  readonly trunks: CarrierTrunks;
  readonly texts: CarrierTexts;
  readonly verification: PhoneVerification;
  readonly webhooks: CarrierWebhooks;
}

/** Builds and caches carrier adapters. */
export interface CarrierAdapterFactory {
  /**
   * The adapter for a carrier account. Cached by credential ID and version,
   * with the current version read from the key ring, as for voice providers.
   */
  adapter(credential: CredentialRef<CarrierKind>): Promise<CarrierAdapter>;
}
