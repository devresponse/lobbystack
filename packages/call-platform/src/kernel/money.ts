/**
 * Money, exact.
 *
 * Carrier and engine prices have more decimals than cents: a minute of a
 * carrier trunk can cost $0.0032. Floating-point dollars would round them, so
 * amounts are whole millionths of the currency's unit.
 *
 * @module
 */

/** An amount of money. */
export interface Money {
  /** The ISO 4217 code, such as `USD` or `CAD`. */
  readonly currency: string;
  /**
   * Millionths of the currency's main unit, as an integer: $0.0085 is 8500.
   * Negative for a credit.
   */
  readonly micros: number;
}
