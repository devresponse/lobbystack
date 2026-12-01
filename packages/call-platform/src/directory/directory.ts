/**
 * The directory: which cell holds each business, number and route token.
 *
 * It is shared by every cell, beside the shared sign-in, and small: a row per
 * cell, business, number and route token. No call waits on it. The call edge
 * reads its own copy, and each cell reads its own bindings, so calls go on
 * while the directory is down; only sign-ups and moves between cells wait.
 *
 * @module
 */

import type { CredentialId, BusinessId, CellId, RouteToken } from '../model/ids.js';
import type { EngineFamily } from '../model/engine.js';
import type { E164 } from '../model/phone.js';

/** Where a cell answers. */
export interface CellAddress {
  readonly cell: CellId;
  /**
   * The HTTPS origin of the cell's admin service, which serves call setup's
   * webhook endpoint and the tool server.
   */
  readonly origin: string;
  /** Where the cell runs, for residency and routing, such as `ca-central`. */
  readonly region: string;
}

/**
 * What a route token names: one engine account, and the cell that serves it.
 * Engines send webhooks to an address with the token in it, the edge's and
 * the cell's own, so each event reaches the cell by two paths.
 */
export interface RouteBinding {
  readonly token: RouteToken;
  readonly cell: CellAddress;
  /** The vendor whose webhooks use this token. */
  readonly family: EngineFamily;
  /** The engine credential the webhooks belong to: a cell's account or a business's own. */
  readonly credential: CredentialId;
}

/** Which cell holds a business or a number. */
export interface Placement {
  readonly cell: CellId;
  readonly business: BusinessId;
}

/** One change to the directory, for the edge's copy. */
export type DirectoryChange =
  | { readonly kind: 'cell'; readonly cell: CellAddress }
  | { readonly kind: 'binding'; readonly binding: RouteBinding }
  | { readonly kind: 'binding-removed'; readonly token: RouteToken };

/** A page of changes, and where the next page starts. */
export interface DirectoryChanges {
  readonly changes: readonly DirectoryChange[];
  readonly cursor: string;
}

/** The shared directory. The source of truth for placements and route tokens. */
export interface Directory {
  /** A cell's address. */
  cell(id: CellId): Promise<CellAddress | null>;
  /** Which cell holds a business. */
  business(id: BusinessId): Promise<Placement | null>;
  /** Which cell and business hold a number, for the carrier's text webhooks. */
  number(number: E164): Promise<Placement | null>;
  /** What a route token names. */
  binding(token: RouteToken): Promise<RouteBinding | null>;
  /** Changes after `cursor`, oldest first, for the edge's copy. `null` starts from the beginning. */
  changesSince(cursor: string | null, limit: number): Promise<DirectoryChanges>;
}

/**
 * Resolves route tokens where calls need them, from local data only: the
 * edge's copy of the directory, or a cell's own table of its bindings.
 */
export interface RouteBindings {
  /** What a token names, or `null` for a token that isn't (or is no longer) bound. */
  resolve(token: RouteToken): Promise<RouteBinding | null>;
}

/**
 * The edge's read-only copy of the route tokens, in Cloudflare D1. It holds
 * no keys and no call state, so losing it loses nothing that can't be copied
 * again.
 */
export interface DirectoryReplica extends RouteBindings {
  /** Where the copy stands; `null` when empty. */
  cursor(): Promise<string | null>;
  /** Applies a page of changes and moves the cursor, in one write. */
  apply(changes: DirectoryChanges): Promise<void>;
}
