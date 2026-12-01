/**
 * Phone numbers, SIP addresses, the keypad, and the SIP answers that steer a
 * call between engines.
 *
 * @module
 */

import type { Brand } from '../kernel/brand.js';

/** A phone number in E.164 form: `+`, a country code and up to 15 digits in all. */
export type E164 = Brand<string, 'E164'>;

/** A caller's number, or `anonymous` when the caller withheld it. */
export type CallerNumber = E164 | 'anonymous';

/** A SIP URI, such as `sip:proj_abc@sip.api.openai.com;transport=tls`. */
export type SipUri = Brand<string, 'SipUri'>;

/** A key on a phone's keypad. */
export type KeypadKey = '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '*' | '#';

/** Where a transfer sends the caller: a phone number or a SIP address. */
export type TransferTarget =
  | { readonly kind: 'number'; readonly number: E164 }
  | { readonly kind: 'sip'; readonly uri: SipUri };

/**
 * A SIP answer that ends the call at the carrier. Twilio doesn't try the
 * trunk's other origination addresses after one of these.
 *
 * - `404 Not Found`: a number we don't serve.
 * - `486 Busy Here`: the business is out of minutes; the caller hears busy.
 * - `603 Decline`: a blocked caller.
 */
export type RefusalStatus = 404 | 486 | 603;

/**
 * The SIP answer that hands the call to the trunk's next origination address,
 * such as ElevenLabs after OpenAI. Twilio's guide says it moves on after a
 * 5xx or no answer in about 4 seconds; phase 1 tests whether OpenAI passes
 * our 503 through unchanged.
 */
export type FailoverStatus = 503;
