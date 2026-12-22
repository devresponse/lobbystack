import { parsePhoneNumberFromString } from "libphonenumber-js/min";

// Phase 1 answers Canadian phones from Canadian numbers only
// (docs/roadmap/sms-ai-replies.md, decision 1): texting a US phone needs
// the business's own US carrier registration, which waits for phase 3.

/** The North American toll-free area codes, which libphonenumber files under the US. */
const TOLL_FREE_AREA_CODES = new Set(["800", "833", "844", "855", "866", "877", "888"]);

/**
 * Whether a number is a Canadian local number: a whole +1 number in E.164
 * whose area code is Canada's and not toll-free. Short codes, letters-only
 * senders and toll-free numbers are not, so a machine or another company's
 * bot never gets an answer.
 */
export function isCanadianLocalNumber(value: string | null | undefined): boolean {
  return localCountry(value) === "CA";
}

/**
 * Whether the receptionist answers a customer's number on WhatsApp, where no
 * carrier's rules apply: a Canadian or US local number first
 * (docs/features/whatsapp.md#who-gets-an-answer).
 */
export function isCanadianOrUsLocalNumber(value: string | null | undefined): boolean {
  return ["CA", "US"].includes(localCountry(value) ?? "");
}

/** The country of a whole +1 number that isn't toll-free. */
function localCountry(value: string | null | undefined): string | undefined {
  if (!value || !/^\+1\d{10}$/.test(value)) return undefined;
  if (TOLL_FREE_AREA_CODES.has(value.slice(2, 5))) return undefined;
  return parsePhoneNumberFromString(value)?.country;
}
