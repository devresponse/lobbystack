/**
 * Getting the right voice provider for a call.
 *
 * Providers are built from credentials, never from variables read at boot,
 * so a business's own key, or a newly saved one, carries the next call on
 * every replica without a restart.
 *
 * @module
 */

import type { CredentialRef } from '../model/credential.js';
import type { EngineFamily, EngineId } from '../model/engine.js';
import type { EngineWebhooks, VoiceProvider } from './provider.js';

/** Builds and caches voice providers. */
export interface VoiceProviderFactory {
  /**
   * The provider for an engine on a credential. Cached by credential ID and
   * version: the factory reads the credential's current version from the key
   * ring, one Redis read, so a reference saved on a call row or in a call's
   * state may be older. Saving a key raises the version, so the next call
   * builds a new provider and the old one is dropped.
   */
  provider(engine: EngineId, credential: CredentialRef): Promise<VoiceProvider>;
  /**
   * The webhook reader for a vendor account. OpenAI sends GPT-Live's and
   * Realtime's events to one address with one secret, so webhooks are read
   * per vendor, before the engine is known.
   */
  webhooks(family: EngineFamily, credential: CredentialRef): Promise<EngineWebhooks>;
}
