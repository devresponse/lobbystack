/**
 * Minting, checking and revoking call tokens.
 *
 * Call setup mints a token for each call; the tool server checks it on every
 * tool request; whoever finishes the call revokes it.
 *
 * @module
 */

import type { Result } from '../kernel/result.js';
import type { Instant, Seconds } from '../kernel/time.js';
import type { CallToken, CallTokenClaims } from '../model/call-token.js';
import type { CallId, ToolName } from '../model/ids.js';

/** What call setup asks a token for: the claims it chooses, and the call's time limit. */
export type CallTokenRequest = Omit<CallTokenClaims, 'issuedAt' | 'expiresAt' | 'keyId'> & {
  /** The call's time limit; the token lives this long plus 5 minutes. */
  readonly timeLimit: Seconds;
};

/** Mints call tokens. */
export interface CallTokenIssuer {
  /** Signs a token for one call with the cell's current signing key. */
  issue(request: CallTokenRequest): Promise<CallToken>;
}

/** Why a call token was refused. */
export type TokenRejection =
  | { readonly reason: 'malformed' }
  | { readonly reason: 'bad-signature' }
  /** Signed with a key that is no longer accepted. */
  | { readonly reason: 'unknown-key' }
  | { readonly reason: 'expired' }
  /** Minted by another cell. */
  | { readonly reason: 'wrong-cell' }
  /** The token doesn't list the tool asked for. */
  | { readonly reason: 'tool-not-allowed'; readonly tool: ToolName }
  /** The call has ended. */
  | { readonly reason: 'revoked' };

/** Checks call tokens. */
export interface CallTokenVerifier {
  /**
   * Checks a token's signature, expiry, cell and, when `tool` is given, its
   * tool list. Reads no database and no Redis: revocation is a separate
   * check, {@link CallRevocations.isRevoked}.
   *
   * @param token - The bearer token exactly as it arrived; unverified input.
   * @param tool - The tool about to run, if any.
   */
  verify(token: string, tool?: ToolName): Promise<Result<CallTokenClaims, TokenRejection>>;
}

/**
 * Ends call tokens early. When a call ends, whoever finishes it sets
 * `call:<id>:ended` in Redis, and every tool request checks it.
 */
export interface CallRevocations {
  /**
   * Revokes every token of the call. Safe to repeat. The mark expires at
   * `until`, the latest a token of the call could expire anyway.
   */
  revoke(call: CallId, until: Instant): Promise<void>;
  /** One Redis read. */
  isRevoked(call: CallId): Promise<boolean>;
}
