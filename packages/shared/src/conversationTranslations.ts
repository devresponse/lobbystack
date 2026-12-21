import { isRuntimeLocale, type RuntimeLocale } from "./locales";
import { queueSlots, queueSlotsErrors } from "./queueSlots";

// Translated transcripts (docs/features/translations.md): each call turn and
// chat or text message can carry a translation into the business's
// translation language, beside the language it was in.

/** The business's translation language: one of the languages calls open in, or null for Off. */
export type TranslationLocale = RuntimeLocale | null;

/** A message's translation is done within seconds; one still waiting after this needs Translate. */
export const MESSAGE_TRANSLATION_WAIT_MS = 2 * 60_000;

/** True for a translation language a business can choose, null (Off) included. */
export function isTranslationLocale(value: unknown): value is TranslationLocale {
  return value === null || isRuntimeLocale(value);
}

// "und" is ISO 639's code for a language that can't be told, "zxx" for no
// language at all and "mul" for several: none of them names one.
const NOT_A_LANGUAGE = new Set(["und", "zxx", "mul", "mis"]);

/**
 * The language a turn or message was in as its primary ISO 639 code, such as
 * "es" for "es-MX", or null when the value names none. Callers can speak
 * languages calls don't open in, so any two- or three-letter code passes.
 */
export function normalizeSpokenLanguage(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const primary = value.trim().toLowerCase().split(/[-_]/)[0] ?? "";
  return /^[a-z]{2,3}$/.test(primary) && !NOT_A_LANGUAGE.has(primary) ? primary : null;
}

/**
 * How many translations one copy of the worker runs at once, on the
 * translations queue that only they use, unless AI_TRANSLATION_CONCURRENCY
 * says otherwise. Each holds its slot while the model answers, mostly waiting
 * on the AI provider, so a slot costs little of the worker's processor.
 */
export const TRANSLATION_CONCURRENCY_DEFAULT = 8;

/**
 * The most AI_TRANSLATION_CONCURRENCY may be. A long conversation goes to the
 * model in up to four requests at once, so 50 translations can be 200
 * requests in flight, and each one's reading and saving shares the worker's
 * database pool.
 */
export const TRANSLATION_CONCURRENCY_MAX = 50;

const TRANSLATION_SLOTS = { name: "AI_TRANSLATION_CONCURRENCY", fallback: TRANSLATION_CONCURRENCY_DEFAULT, max: TRANSLATION_CONCURRENCY_MAX };

/**
 * AI_TRANSLATION_CONCURRENCY, which the worker reads as it starts, as a whole
 * number from 1 to 50; unset or empty means 8. Throws on anything else, naming
 * the setting, so a mistake stops the worker rather than read as another number.
 */
export function translationConcurrency(env: Readonly<Record<string, string | undefined>> = process.env): number {
  return queueSlots(TRANSLATION_SLOTS, env);
}

/** What's wrong with AI_TRANSLATION_CONCURRENCY, if anything, so the worker can refuse to start and say so. */
export function translationConcurrencyErrors(env: Readonly<Record<string, string | undefined>>): string[] {
  return queueSlotsErrors(TRANSLATION_SLOTS, env);
}
