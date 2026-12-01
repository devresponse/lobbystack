/**
 * Nominal types for values that share a shape but not a meaning.
 *
 * A call carries many string IDs at once: our call ID, the engine's call ID,
 * the business, the receptionist, the credential. Passing one where another is
 * wanted is the commonest bug in code like this, and plain `string` lets it
 * through. A brand makes the compiler refuse it, at no cost at run time.
 *
 * An adapter applies a brand once, at the boundary where the value enters the
 * platform: after parsing a webhook, reading a row or minting a new ID. Code
 * above the boundary never casts.
 *
 * @module
 */

/**
 * A `Base` value marked with `Name`. Two brands with different names are not
 * assignable to each other, though both are assignable to `Base`.
 *
 * @example
 * ```ts
 * type CallId = Brand<string, 'CallId'>;
 * type BusinessId = Brand<string, 'BusinessId'>;
 * declare function finish(call: CallId): void;
 * declare const business: BusinessId;
 * finish(business); // error: a BusinessId is not a CallId
 * ```
 */
export type Brand<Base, Name extends string> = Base & { readonly __brand: Name };
