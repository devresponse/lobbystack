/**
 * Routes: where a number's calls go, kept as data.
 *
 * A route is a carrier trunk with an ordered list of origination addresses,
 * one per engine vendor. The carrier tries them in order, so failover between
 * vendors works even while our servers are down. Routes are shared: every
 * number with the same carrier account, engine account and engine order uses
 * one, so a cell on its own accounts needs two per carrier, OpenAI first and
 * ElevenLabs first. Each business's own OpenAI project needs a route of its
 * own, since the project is in the SIP address.
 *
 * @module
 */

import type { AbortSignalLike, Instant } from '../kernel/time.js';
import type { CarrierKind, CredentialRef } from '../model/credential.js';
import type { EngineFamily } from '../model/engine.js';
import type { CarrierNumberId, CellId, RouteId, TrunkId } from '../model/ids.js';
import type { E164, SipUri } from '../model/phone.js';

/** One origination address on a trunk. */
export interface RouteTarget {
  /** The vendor that answers at this address. */
  readonly family: EngineFamily;
  /**
   * The address: `sip:proj_<project>@sip.api.openai.com;transport=tls` for
   * OpenAI, `sip:sip.rtc.elevenlabs.io;transport=tls` for ElevenLabs.
   */
  readonly sipUri: SipUri;
  /** Tried lowest first. */
  readonly priority: number;
  /** Shares calls among addresses of equal priority. */
  readonly weight: number;
}

/** What a trunk should look like. */
export interface EngineRoute {
  readonly cell: CellId;
  /** The carrier account the trunk lives in. */
  readonly carrierCredential: CredentialRef<CarrierKind>;
  /** Whose engine accounts the calls go to: the cell's or a business's own. */
  readonly engineCredential: CredentialRef;
  /** The origination addresses, in order. TLS for signalling and SRTP for audio on every one. */
  readonly targets: readonly [RouteTarget, ...RouteTarget[]];
}

/** A trunk at a carrier: a Twilio trunk SID or a Telnyx FQDN connection ID. */
export interface RouteRef {
  readonly carrier: CarrierKind;
  readonly trunkId: TrunkId;
}

/** What the carrier has for a trunk now, to compare with its route. */
export interface TrunkState {
  readonly ref: RouteRef;
  readonly targets: readonly RouteTarget[];
  /** Whether the trunk carries out the engines' SIP REFER transfers. */
  readonly transfersAllowed: boolean;
  /** Whether signalling uses TLS and audio SRTP. */
  readonly secure: boolean;
}

/** A row of the `carrier_routes` table: a route and the trunk that serves it. */
export interface CarrierRoute {
  readonly id: RouteId;
  readonly route: EngineRoute;
  /** The trunk, once made. */
  readonly ref: RouteRef | null;
  /** When the daily check last found the trunk matching. */
  readonly checkedAt: Instant | null;
}

/** The cell's `carrier_routes` table. */
export interface CarrierRouteStore {
  /**
   * The route for these accounts and this engine order, created if there is
   * none yet. Numbers that share accounts and order share the route.
   */
  routeFor(route: EngineRoute): Promise<CarrierRoute>;
  /** A route by ID. */
  get(id: RouteId): Promise<CarrierRoute | null>;
  /** A page of routes, for the daily check. */
  list(after: RouteId | null, limit: number): Promise<readonly CarrierRoute[]>;
  /** Records the trunk that serves a route and when it was found matching. */
  saveTrunk(id: RouteId, ref: RouteRef, checkedAt: Instant): Promise<void>;
}

/** What the daily check found. */
export interface ReconcileReport {
  readonly checked: number;
  /** Trunks put back the way their route says. */
  readonly corrected: readonly RouteId[];
  /** Trunks the check couldn't reach or correct. */
  readonly failed: readonly { readonly route: RouteId; readonly detail: string }[];
}

/** Keeps every trunk the way its route says. */
export interface RouteReconciler {
  /**
   * Makes sure a number's route has its trunk at the carrier, and points the
   * number at it. Safe to repeat.
   */
  place(number: { readonly id: CarrierNumberId; readonly e164: E164 }, route: EngineRoute): Promise<RouteRef>;
  /**
   * Compares each route with its trunk and puts back anything changed by
   * hand. Runs daily as a job; safe to repeat.
   */
  reconcile(signal?: AbortSignalLike): Promise<ReconcileReport>;
}
