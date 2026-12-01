/**
 * Secrets, and what each provider's credential holds.
 *
 * Only two places ever see a secret's value: the key ring, which decrypts it,
 * and the adapter that puts it into a request to its provider. Everything
 * else passes a {@link CredentialRef}.
 *
 * @module
 */

import type { CredentialRef, ProviderKind } from '../model/credential.js';

/**
 * A secret value that resists being logged by accident: it prints, and
 * serializes to JSON, as `[secret]`.
 */
export interface Secret {
  /** The value. Call it only where the value goes straight into a request. */
  reveal(): string;
  /** Always `[secret]`, so `JSON.stringify` can't leak the value. */
  toJSON(): string;
  /** Always `[secret]`, so string templates can't leak the value. */
  toString(): string;
}

/**
 * Two secrets for checking a provider's webhooks, so one can rotate while
 * webhooks signed with the other still verify. A request passes if either
 * matches.
 */
export interface WebhookSecrets {
  readonly current: Secret;
  readonly previous?: Secret;
}

/** What each provider's credential holds. */
export interface ProviderSecrets {
  readonly openai: {
    /** Calls OpenAI's REST API: accept, reject, hang up, refer, recordings. */
    readonly apiKey: Secret;
    /** The OpenAI project, which is also the user part of the trunk's SIP address. */
    readonly projectId: string;
    /** Checks the project's webhooks (Standard Webhooks signatures). */
    readonly webhookSecrets: WebhookSecrets;
  };
  readonly elevenlabs: {
    readonly apiKey: Secret;
    /** Checks the workspace's initiation and post-call webhooks. */
    readonly webhookSecrets: WebhookSecrets;
  };
  readonly twilio: {
    /** The account or subaccount. */
    readonly accountSid: string;
    /**
     * The auth tokens, current and previous. Twilio signs its webhooks with
     * the auth token, so they double as the webhook secrets.
     */
    readonly authTokens: WebhookSecrets;
    /** The Verify service for verification codes, if this account sends them. */
    readonly verifyServiceId?: string;
  };
  readonly telnyx: {
    readonly apiKey: Secret;
    /** Telnyx's public key, for its Ed25519 webhook signatures. Not secret. */
    readonly webhookPublicKey: string;
    /** The Verify profile for verification codes, if this account sends them. */
    readonly verifyProfileId?: string;
  };
}

/**
 * A credential with its secrets. An adapter asks for it just before calling
 * its provider and keeps it no longer than its cache entry for this version.
 */
export interface RevealedCredential<P extends ProviderKind = ProviderKind> {
  readonly ref: CredentialRef<P>;
  readonly secrets: ProviderSecrets[P];
}
