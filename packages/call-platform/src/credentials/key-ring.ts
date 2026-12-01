/**
 * The key ring: each cell's store of provider credentials and signing keys.
 *
 * It holds the cell's OpenAI, ElevenLabs and Twilio (later Telnyx)
 * credentials, two webhook secrets for each, the call-token keys, and each
 * business's own credentials. Secrets are encrypted in Postgres. A version
 * number per credential in Redis lets every replica see a newly saved key on
 * its next call, with no restart and no deploy.
 *
 * @module
 */

import type { Result } from '../kernel/result.js';
import type { Instant } from '../kernel/time.js';
import type { CredentialRef, CredentialVersion, ProviderKind } from '../model/credential.js';
import type { BusinessId, CredentialId, KeyId } from '../model/ids.js';
import type { ProviderSecrets, RevealedCredential, Secret } from './secrets.js';

/** Which credential a business's calls use with a provider, and its state. */
export type CredentialChoice =
  /** Use this credential. */
  | { readonly status: 'ready'; readonly credential: CredentialRef }
  /**
   * The business's own credential, which its provider refused. Calls on it
   * stop until an owner fixes it; it is never swapped for the cell's
   * (open decision 8).
   */
  | { readonly status: 'failing'; readonly credential: CredentialRef; readonly since: Instant }
  /** Neither the business nor the cell has one for this provider. */
  | { readonly status: 'missing' };

/** Why a credential's secrets couldn't be revealed. */
export type RevealFailure =
  /** No such credential, or it was removed. */
  | { readonly reason: 'not-found' }
  /** The reference is older than the stored credential; reload it and rebuild the adapter. */
  | { readonly reason: 'stale-version'; readonly current: CredentialVersion };

/** A key for signing and checking call tokens. */
export interface TokenKey {
  readonly id: KeyId;
  readonly secret: Secret;
}

/**
 * The cell's call-token keys. Two are live at a time so a key can rotate
 * without breaking a call in progress.
 */
export interface CallTokenKeys {
  /** The newest key: every new token is signed with it. */
  readonly signing: TokenKey;
  /** Every key a token may still carry: the newest and the one before. */
  readonly accepted: readonly [TokenKey, ...TokenKey[]];
}

/** Reads credentials. Every part that calls a provider uses it, through an adapter factory. */
export interface KeyRing {
  /**
   * The credential a business's calls use with a provider: the business's own
   * when it saved one, otherwise the cell's.
   */
  choose(business: BusinessId, provider: ProviderKind): Promise<CredentialChoice>;
  /** The cell's own credential for a provider, for work that belongs to no business, such as the cell's trunks. */
  cellCredential<P extends ProviderKind>(provider: P): Promise<CredentialRef<P>>;
  /**
   * A credential at its current version: one Redis read for the version.
   * Adapter factories call it for each call to find out whether their cached
   * adapter is still current.
   */
  current(id: CredentialId): Promise<CredentialRef | null>;
  /**
   * Decrypts a credential's secrets. Refuses a reference older than the
   * stored credential, so an adapter cached before a key changed can't go on
   * using the old key.
   */
  reveal<P extends ProviderKind>(ref: CredentialRef<P>): Promise<Result<RevealedCredential<P>, RevealFailure>>;
  /** The cell's call-token keys. */
  callTokenKeys(): Promise<CallTokenKeys>;
}

/** How a provider refused a credential. */
export interface CredentialRefusal {
  readonly reason: 'bad-key' | 'no-funds' | 'suspended' | 'quota';
  readonly detail?: string;
}

/**
 * Keeps track of credentials that providers refuse. Call setup and the
 * adapters report here, and it decides who hears about it.
 */
export interface CredentialHealth {
  /**
   * Records that a provider refused a credential. A business's own
   * credential is marked failing and the business's owners are told, once
   * per episode, however many calls fail; a cell credential alerts the
   * operators.
   */
  refused(credential: CredentialRef, refusal: CredentialRefusal): Promise<void>;
  /** Clears a failing mark once the provider accepts the credential again. */
  accepted(credential: CredentialRef): Promise<void>;
}

/**
 * Writes to the key ring: the dashboard's settings for a business's own
 * accounts, and the operators' rotations. Every write raises the
 * credential's version.
 */
export interface KeyRingAdmin {
  /**
   * Saves a business's own credential for a provider, replacing any earlier
   * one. The caller has already checked the credential with its provider.
   */
  saveBusinessCredential<P extends ProviderKind>(
    business: BusinessId,
    provider: P,
    secrets: ProviderSecrets[P],
  ): Promise<CredentialRef<P>>;
  /** Removes a business's own credential; its calls go back to the cell's account. */
  removeBusinessCredential(business: BusinessId, provider: ProviderKind): Promise<void>;
  /** Makes `next` the current webhook secret and keeps the old one as previous. */
  rotateWebhookSecret(id: CredentialId, next: Secret): Promise<CredentialVersion>;
  /** Adds a new signing key and drops the oldest accepted one. */
  rotateCallTokenKey(): Promise<KeyId>;
}
