/**
 * References to provider credentials.
 *
 * Every adapter is built from one credential: the cell's own account by
 * default, or a business's own OpenAI key, ElevenLabs key or Twilio account.
 * The reference travels everywhere: on the call row, in the call's state, in
 * logs. The secrets behind it stay in the key ring and in the adapter that
 * uses them.
 *
 * @module
 */

import type { Brand } from '../kernel/brand.js';
import type { BusinessId, CellId, CredentialId } from './ids.js';

/** The outside companies whose accounts the platform uses. */
export type ProviderKind = 'openai' | 'elevenlabs' | 'twilio' | 'telnyx';

/** A provider that carries calls and texts. */
export type CarrierKind = Extract<ProviderKind, 'twilio' | 'telnyx'>;

/** Whose account a credential opens. */
export type CredentialOwner =
  | { readonly kind: 'cell'; readonly cellId: CellId }
  | { readonly kind: 'business'; readonly businessId: BusinessId };

/**
 * A credential's version. It rises each time the credential is saved or a
 * secret rotates, so an adapter cached for an older version is never used
 * again.
 */
export type CredentialVersion = Brand<number, 'CredentialVersion'>;

/**
 * Names a credential without carrying its secrets. Safe to store, log and
 * pass between parts and processes.
 */
export interface CredentialRef<P extends ProviderKind = ProviderKind> {
  readonly id: CredentialId;
  readonly provider: P;
  readonly owner: CredentialOwner;
  readonly version: CredentialVersion;
}
